import { defineFixture } from '@/component-fixtures/component-fixture'
import { NamedCodexSettings } from './NamedCodexSettings'

export const register = defineFixture({
  width: 540,
  render: () => (
    <div className="bg-background p-4">
      <NamedCodexSettings
        row={{
          agentId: 'codex',
          label: 'Codex',
          homepageUrl: 'https://openai.com/codex',
          defaultCmd: 'codex',
          defaultArgs: '',
          defaultEnv: {},
          isDetected: true,
          isEnabled: true,
          cmdOverride: undefined,
          argsOverride: '',
          envOverride: {},
          onSetEnabled: () => {},
          onSaveOverride: () => {},
          onSaveArgs: () => {},
          onSaveEnv: () => {},
          expanded: false,
          onExpandedChange: () => {}
        }}
        profiles={[]}
      />
    </div>
  ),
  interact: (frame) => {
    frame.querySelector<HTMLButtonElement>('button[aria-label]')?.click()
  }
})
