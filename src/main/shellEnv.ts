import { defaultShell, loginShellOutput } from './exec'

const MARK = '__SLDEV_ENV__'

/**
 * Apps launched from a desktop/dock don't inherit the PATH users set up in their shell rc files
 * (nvm, pyenv, cargo, homebrew…). Ask an interactive login shell for its environment once at
 * startup and merge it into process.env, so terminals, runtimes and editor detection all see it.
 */
export async function loadShellEnv(timeoutMs = 5000): Promise<void> {
  if (process.platform === 'win32') return
  const { shell } = defaultShell()
  const script = `'${process.execPath}' -e 'process.stdout.write("${MARK}"+JSON.stringify(process.env)+"${MARK}")'`
  const out = await loginShellOutput(shell, ['-ilc', script], { ...process.env, ELECTRON_RUN_AS_NODE: '1' }, timeoutMs)
  const m = out?.split(MARK) ?? []
  if (m.length >= 3) {
    try {
      const env = JSON.parse(m[1]) as Record<string, string>
      delete env.ELECTRON_RUN_AS_NODE
      for (const k of ['SHLVL', '_', 'OLDPWD', 'PWD']) delete env[k]
      Object.assign(process.env, env)
    } catch {
      // keep the inherited env
    }
  }
}
