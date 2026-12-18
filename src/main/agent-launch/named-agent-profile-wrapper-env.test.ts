import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { resolveProfileWrapperEnv } from './named-agent-profile-wrapper-env'

const tempDirs: string[] = []

function makeTempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'orca-wrapper-env-'))
  tempDirs.push(dir)
  return dir
}

afterEach(() => {
  while (tempDirs.length > 0) {
    rmSync(tempDirs.pop()!, { recursive: true, force: true })
  }
})

describe('resolveProfileWrapperEnv', () => {
  it.runIf(process.platform === 'darwin')(
    'pins the Darwin Cursor home instead of the alternate XDG branch',
    async () => {
      const home = makeTempDir()
      const command = join(home, 'cursor-agent-test')
      writeFileSync(
        command,
        [
          '#!/bin/sh',
          'ISOLATED=1',
          'PROFILE_NAME=test',
          'PROFILE_HOME="$REAL_HOME/.local/share/harness-proxy/homes/cursor-${PROFILE_NAME}"',
          'export CURSOR_CONFIG_DIR="$PROFILE_HOME/.cursor"',
          'export CURSOR_CONFIG_DIR="$REAL_HOME/.config/cursor-${PROFILE_NAME}"'
        ].join('\n')
      )
      const wrapper = await resolveProfileWrapperEnv(command, {}, home)
      expect(wrapper.cursorConfigDir).toBe(
        join(home, '.local/share/harness-proxy/homes/cursor-test/.cursor')
      )
    }
  )
  it('reads harness-style wrapper defaults and .env overrides without executing the script', async () => {
    const home = makeTempDir()
    const binDir = join(home, '.local', 'bin')
    const cfgDir = join(home, '.config', 'harness-proxy')
    mkdirSync(binDir, { recursive: true })
    mkdirSync(cfgDir, { recursive: true })

    const scriptPath = join(binDir, 'agy-jose')
    writeFileSync(
      scriptPath,
      [
        '#!/usr/bin/env bash',
        'REAL_HOME="${HARNESS_REAL_HOME:-$HOME}"',
        'CFG="$REAL_HOME/.config/harness-proxy/agy-jose.env"',
        '[ -f "$CFG" ] && . "$CFG"',
        'PROFILE_NAME="${PROFILE_NAME:-jose}"',
        'ISOLATED="${ISOLATED:-1}"',
        'TLS_HOST="${TLS_HOST:-switch.lakebin.shop}"',
        'TLS_PORT="${TLS_PORT:-17891}"',
        'PROXY_HOST="${PROXY_HOST:-104.168.96.72}"',
        'PROXY_PORT="${PROXY_PORT:-17890}"',
        'PROXY_USER="${PROXY_USER:-}"',
        'PROXY_PASS="${PROXY_PASS:-}"',
        'MULTI_SCHEME="1"',
        'exit 99'
      ].join('\n')
    )
    writeFileSync(
      join(cfgDir, 'agy-jose.env'),
      ['TLS_PORT=28891', 'PROXY_USER=alice', 'PROXY_PASS=s3cr3t'].join('\n')
    )

    const resolved = await resolveProfileWrapperEnv(scriptPath, {}, home)
    expect(resolved.isWrapperScript).toBe(true)
    expect(resolved.profileName).toBe('jose')
    expect(resolved.isolated).toBe(true)
    expect(resolved.proxyUrl).toBe('https://alice:s3cr3t@switch.lakebin.shop:28891')
    expect(resolved.agyProfileHome).toBe(
      join(home, '.local', 'share', 'harness-proxy', 'homes', 'agy-jose')
    )
    expect(resolved.grokAuthPath).toBe(join(home, '.grok', 'auth-jose.json'))
    expect(resolved.codexHome).toBe(join(home, '.codex-jose'))
  })

  it('honors the harness isolation guard without falling back from a missing isolated login', async () => {
    const home = makeTempDir()
    const script = join(home, 'grok-us')
    writeFileSync(
      script,
      [
        '#!/usr/bin/env bash',
        'CFG="$REAL_HOME/grok.env"',
        '[ -f "$CFG" ] && . "$CFG"',
        'PROFILE_NAME="${PROFILE_NAME:-us}"',
        'ISOLATED="${ISOLATED:-0}"',
        'if [ "$ISOLATED" = "1" ]; then',
        '  mkdir -p "$REAL_HOME/.grok"',
        '  export GROK_AUTH_PATH="$REAL_HOME/.grok/auth-${PROFILE_NAME}.json"',
        'fi'
      ].join('\n')
    )
    mkdirSync(join(home, '.grok'))
    const shared = join(home, '.grok', 'auth.json')
    writeFileSync(shared, '{}')
    expect((await resolveProfileWrapperEnv(script, {}, home)).grokAuthPath).toBe(shared)
    writeFileSync(join(home, 'grok.env'), 'ISOLATED=1\nPROFILE_NAME=jose')
    expect((await resolveProfileWrapperEnv(script, {}, home)).grokAuthPath).toBe(
      join(home, '.grok', 'auth-jose.json')
    )
    writeFileSync(script, '#!/bin/bash\nISOLATED=0\nexport GROK_AUTH_PATH="$HOME/custom.json"')
    expect((await resolveProfileWrapperEnv(script, {}, home)).grokAuthPath).toBe(
      join(home, 'custom.json')
    )
  })

  it('prefers explicit preferences.env overrides and normalizes socks5h URLs', async () => {
    const home = makeTempDir()
    const binDir = join(home, '.local', 'bin')
    mkdirSync(binDir, { recursive: true })
    const scriptPath = join(binDir, 'grok-us')
    writeFileSync(
      scriptPath,
      [
        '#!/usr/bin/env bash',
        'PROFILE_NAME="${PROFILE_NAME:-us}"',
        'ISOLATED="${ISOLATED:-0}"',
        'TLS_HOST="${TLS_HOST:-lever.lakebin.shop}"',
        'TLS_PORT="${TLS_PORT:-17891}"',
        'MULTI_SCHEME="1"'
      ].join('\n')
    )

    const resolved = await resolveProfileWrapperEnv(
      scriptPath,
      {
        GROK_AUTH_PATH: '/custom/grok/auth.json',
        GROK_US_SCHEME: 'socks5',
        GROK_US_PORT: '1080'
      },
      home
    )
    expect(resolved.grokAuthPath).toBe('/custom/grok/auth.json')
    expect(resolved.proxyUrl).toBeNull()

    const withPlainHost = join(binDir, 'grok-alt')
    writeFileSync(
      withPlainHost,
      [
        '#!/usr/bin/env bash',
        'PROFILE_NAME="alt"',
        'PROXY_HOST="127.0.0.1"',
        'PROXY_PORT="1080"',
        'MULTI_SCHEME="1"'
      ].join('\n')
    )
    const socks = await resolveProfileWrapperEnv(withPlainHost, { GROK_ALT_SCHEME: 'socks5' }, home)
    expect(socks.proxyUrl).toBe('socks5://127.0.0.1:1080')
  })

  it('skips binary executables cleanly', async () => {
    const dir = makeTempDir()
    const binaryPath = join(dir, 'codex')
    writeFileSync(binaryPath, Buffer.from([0x7f, 0x45, 0x4c, 0x46, 0x00, 0x01]))
    const resolved = await resolveProfileWrapperEnv(binaryPath, {}, dir)
    expect(resolved.isWrapperScript).toBe(false)
    expect(resolved.proxyUrl).toBeNull()
  })
})
