// Local-only transport experiment. No host proxy settings, accounts or external targets.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { once } from 'node:events'
import { createServer as http } from 'node:http'
import { createServer as https } from 'node:https'
import { createServer as tcp, connect } from 'node:net'
import { ProxyAgent, request } from 'undici'

const pem = execFileSync(
  'openssl',
  [
    'req',
    '-x509',
    '-newkey',
    'rsa:2048',
    '-nodes',
    '-days',
    '1',
    '-subj',
    '/CN=localhost',
    '-addext',
    'subjectAltName=DNS:localhost,IP:127.0.0.1,DNS:meter.invalid',
    '-keyout',
    '-',
    '-out',
    '-'
  ],
  { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }
)
const cert = pem.slice(pem.indexOf('-----BEGIN CERTIFICATE-----'))
const tls = { key: pem, cert }
const local = '127.0.0.1'
const servers = []
const sockets = new Set()
const listen = async (server) => {
  servers.push(server)
  server.on('connection', (socket) => {
    sockets.add(socket)
    socket.on('error', () => {})
    socket.on('close', () => sockets.delete(socket))
  })
  server.listen(0, local)
  await once(server, 'listening')
  return server.address().port
}
let hits = 0
const port = await listen(
  https(tls, (req, res) => {
    hits++
    assert.equal(req.headers['proxy-authorization'], undefined)
    res.write('stream-')
    res.end('ok')
  })
)
const dest = `https://meter.invalid:${port}`
function forward(client) {
  const upstream = connect(port, local)
  upstream.on('error', () => client.destroy())
  client.on('close', () => upstream.destroy())
  client.pipe(upstream).pipe(client)
}
const basic = `Basic ${Buffer.from('alice:pass').toString('base64')}`
async function tunnel(protocol, auth) {
  const facts = { connections: 0, offeredNone: false }
  const server =
    protocol === 'socks5'
      ? tcp((socket) => {
          let state = 0,
            buffer = Buffer.alloc(0)
          socket.on('data', function read(chunk) {
            buffer = Buffer.concat([buffer, chunk])
            if (state === 0) {
              if (buffer.length < 2 || buffer.length < 2 + buffer[1]) {
                return
              }
              assert.equal(buffer[0], 5)
              const methods = buffer.subarray(2, 2 + buffer[1])
              facts.offeredNone = methods.includes(0)
              assert(methods.includes(auth ? 2 : 0))
              socket.write(Buffer.from([5, auth ? 2 : 0]))
              state = auth ? 1 : 2
            } else if (state === 1) {
              if (
                buffer.length < 2 ||
                buffer.length < 3 + buffer[1] ||
                buffer.length < 3 + buffer[1] + buffer[2 + buffer[1]]
              ) {
                return
              }
              const valid = buffer.equals(Buffer.from('\x01\x05alice\x04pass'))
              socket.write(Buffer.from([1, valid ? 0 : 1]))
              if (!valid) {
                socket.end()
                return
              }
              state = 2
            } else {
              if (buffer.length < 5 || buffer.length < 7 + buffer[4]) {
                return
              }
              assert.deepEqual([...buffer.subarray(0, 4)], [5, 1, 0, 3])
              assert.equal(buffer.subarray(5, 5 + buffer[4]).toString(), 'meter.invalid')
              assert.equal(buffer.readUInt16BE(5 + buffer[4]), port)
              facts.connections++
              socket.off('data', read)
              socket.write(Buffer.from([5, 0, 0, 1, 127, 0, 0, 1, 0, 1]))
              forward(socket)
            }
            buffer = Buffer.alloc(0)
          })
        })
      : protocol === 'https'
        ? https(tls)
        : http()
  if (protocol !== 'socks5') {
    server.on('connect', (req, socket) => {
      assert.equal(req.url, `meter.invalid:${port}`)
      if (req.headers['proxy-authorization'] !== (auth ? basic : undefined)) {
        socket.end('HTTP/1.1 407 Proxy Authentication Required\r\nContent-Length: 0\r\n\r\n')
        return
      }
      facts.connections++
      socket.write('HTTP/1.1 200 Connection Established\r\n\r\n')
      forward(socket)
    })
  }
  const route = await listen(server)
  async function probe(wrong = false, trusted = true) {
    const credentials = auth ? `alice:${wrong ? 'wrong' : 'pass'}@` : ''
    const uri = `${protocol}://${credentials}${local}:${route}`
    const dispatcher = new ProxyAgent({
      uri,
      requestTls: { ca: cert, rejectUnauthorized: true },
      ...(protocol === 'https'
        ? {
            proxyTls: { servername: 'localhost', ca: trusted ? cert : [], rejectUnauthorized: true }
          }
        : {})
    })
    try {
      const response = await request(dest, { dispatcher, signal: AbortSignal.timeout(4000) })
      return await response.body.text()
    } finally {
      await dispatcher.destroy()
    }
  }
  const before = hits
  if (protocol === 'https') {
    await assert.rejects(probe(false, false))
  }
  if (auth) {
    await assert.rejects(probe(true))
  }
  assert.equal(hits, before)
  assert.equal(await probe(), 'stream-ok')
  assert.equal(hits, before + 1)
  assert.equal(facts.connections, 1)
  console.log(
    'PASS',
    protocol,
    auth ? 'user/password' : 'anonymous',
    auth && facts.offeredNone ? 'LIMIT: accepts no-auth negotiation' : ''
  )
}
try {
  for (const protocol of ['http', 'https', 'socks5']) {
    for (const auth of [false, true]) {
      await tunnel(protocol, auth)
    }
  }
} finally {
  for (const socket of sockets) {
    socket.destroy()
  }
  for (const server of servers) {
    server.close()
  }
}
