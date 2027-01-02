import { app, BrowserWindow, clipboard, dialog, globalShortcut, ipcMain, Menu, nativeImage, nativeTheme, shell, type MenuItemConstructorOptions, type WebContents } from 'electron'
import { existsSync, renameSync, statSync, writeFileSync } from 'fs'
import { arch, homedir, release, type as osType } from 'os'
import { basename, isAbsolute, join } from 'path'
import { DEFAULT_SETTINGS, type AppInfo, type AppSettings, type PtyCreateOptions, type StoreFiles } from '@shared/types'
import { clampZoom, resolveTheme, THEME_ARG, titleBarHeight, WINDOW_COLORS, type ResolvedTheme } from '@shared/theme'
import type { MergeMethod, ReviewPayload } from '@shared/ship'
import { PtyManager, setShellOverride, type PtySink } from './pty'
import { DirWatchers, existingFiles, readDir, walkFiles } from './fs'
import type { ShellKind } from '@shared/argv'
import { detectEditors, openDiffInEditor, openInEditor, terminalEditorCommand, terminalEditorGoto } from './editors'
import { recentStalls, traceIpc, watchMainLoop, watchWindow } from './stalls'
import { clearLogs, noteError, pruneLogs, readLogs, recentErrors, watchMainErrors } from './errorLog'
import { spawnName } from '@shared/stalls'
import * as git from './git'
import * as gh from './github'
import * as notes from './notes'
import * as specs from './specs'
import * as profiles from './profiles'
import * as missionKinds from './missionKinds'
import * as memory from './memory'
import * as context from './context'
import * as diagram from './diagram'
import * as rules from './rules'
import * as factory from './factory'
import * as evals from './evals'
import * as boardFile from './boardFile'
import { createProjectFolder, readNewProjectResult } from './newProject'
import { missionTokens, type UsageRequest } from './usage'
import * as vault from './vault'
import * as phone from './phone'
import { phoneSettings, stillWaits, type PhoneAlert, type PhoneChannel, type PhoneReply, type PhoneRequest } from '@shared/phone'
import { createSkill, listClaudeAssets, listMcpServers } from './claudeAssets'
import { installSkills, listDrafts, settleDraft, skillsState } from './sldevSkills'
import { knownTranscripts, startHookServer } from './hooks'
import { importSshConfig, ping as pingHost, SshManager } from './ssh'
import type { AgentProfile, CredentialInput, DockerAction, PortForward, SshConnection, WorktreeInfo } from '@shared/types'
import type { CreateRepoRequest } from '@shared/newProject'
import { JsonStore } from './store'
import { detectRuntimes, detectScripts } from './runtimes'
import { loadShellEnv } from './shellEnv'
import { containerResolver, pathResolver, setTargetResolver, targetFor } from './exec'
import { containerSettingFor } from '@shared/workspaceTarget'
import * as targets from './missionTargets'
import * as wsl from './wsl'
import { checkSetup } from './setup'
import { containerAction, containerProjectTarget, containersForFolder, containerSettingFrom, listContainers, readyTarget, startContainer } from './docker'
import { checkForUpdates, installUpdate, startUpdateChecks, updateStatus } from './updater'

const isMac = process.platform === 'darwin'
const userData = (): string => app.getPath('userData')

// The app was called "sldev" before; carry its data dir over once (connections, settings, notes…).
function migrateLegacyUserData(): void {
  const current = app.getPath('userData')
  const legacy = join(app.getPath('appData'), 'sldev')
  if (basename(current) !== 'sldev-io' || existsSync(current) || !existsSync(legacy)) return
  try {
    renameSync(legacy, current)
  } catch (err) {
    console.error('could not migrate legacy user data', err)
  }
}
// One copy at a time: a second one overwrites the data folder's stores, Claude hook settings and MCP endpoint, and the
// first one's agents then call a program and port that are gone (an AppImage is mounted somewhere new on every start).
// Only the installed app, so `npm run dev` still starts next to it. Exits before anything here touches the folder.
const onlyCopy = !app.isPackaged || app.requestSingleInstanceLock()
if (!onlyCopy) app.exit(0)
else migrateLegacyUserData()

let win: BrowserWindow | null = null
/** when the window last lost focus; 0 while it has it */
let blurredAt = 0
const ptys = new PtyManager()
const ssh = new SshManager(() => stores.connections.get().connections)
// fs.watch sees nothing on a WSL distro's share: those folders are polled
const watchers = new DirWatchers(() => win?.webContents ?? null, (dir) => targetFor(dir, 'app').kind !== 'local')
let settings: JsonStore<AppSettings>
let layout: JsonStore<{ layout: unknown }>
let stores: { [K in keyof StoreFiles]: JsonStore<StoreFiles[K]> }

// one sink per window, so killOwnedBy finds the ptys a window created
const sinks = new WeakMap<WebContents, PtySink>()
function windowSink(wc: WebContents): PtySink {
  let sink = sinks.get(wc)
  if (!sink) {
    sink = {
      data: (id, data) => !wc.isDestroyed() && wc.send('pty:data', id, data),
      exit: (id, code) => !wc.isDestroyed() && wc.send('pty:exit', id, code),
      closed: () => wc.isDestroyed()
    }
    sinks.set(wc, sink)
  }
  return sink
}

function focusWindow(): void {
  if (!win || win.isDestroyed()) return
  if (win.isMinimized()) win.restore()
  win.show()
  win.focus()
}

function createWindow(): void {
  const theme = resolveTheme(settings.get().theme, nativeTheme.shouldUseDarkColors)
  const colors = WINDOW_COLORS[theme]
  const zoom = clampZoom(settings.get().uiZoom)
  win = new BrowserWindow({
    width: 1440,
    height: 900,
    minWidth: 760,
    minHeight: 480,
    show: false,
    backgroundColor: colors.background,
    title: 'sldev-io',
    // macOS and Windows take the icon from the app bundle / exe
    ...(process.platform === 'linux' ? { icon: app.isPackaged ? join(process.resourcesPath, 'icon.png') : join(__dirname, '../../build/icons/512x512.png') } : {}),
    titleBarStyle: 'hidden',
    ...(isMac
      ? { trafficLightPosition: { x: 12, y: 12 } }
      : { titleBarOverlay: { color: colors.background, symbolColor: colors.symbol, height: titleBarHeight(zoom) } }),
    webPreferences: {
      preload: join(__dirname, '../preload/index.js'),
      // read by the preload, so the page paints in the right theme before settings load
      additionalArguments: [THEME_ARG + theme],
      zoomFactor: zoom,
      sandbox: true,
      contextIsolation: true
    }
  })

  win.once('ready-to-show', () => win?.show())
  watchWindow(win)
  const wc = win.webContents
  const cleanup = (): void => {
    ptys.killOwnedBy(windowSink(wc))
    ssh.killOwnedBy(wc)
  }
  wc.on('destroyed', cleanup)
  wc.on('render-process-gone', cleanup)
  wc.setWindowOpenHandler(({ url }) => {
    if (/^https?:\/\//.test(url)) shell.openExternal(url)
    return { action: 'deny' }
  })
  // the phone channel sends alerts only once the window has been in the background for a while
  win.on('blur', () => (blurredAt = Date.now()))
  win.on('focus', () => (blurredAt = 0))
  win.on('closed', () => {
    win = null
    watchers.closeAll()
  })

  if (process.env.ELECTRON_RENDERER_URL) win.loadURL(process.env.ELECTRON_RENDERER_URL)
  else win.loadFile(join(__dirname, '../renderer/index.html'))
}

function buildMenu(): void {
  // Keyboard shortcuts live in the renderer; the menu exists for OS conventions (copy/paste, quit, devtools).
  const template: MenuItemConstructorOptions[] = [
    ...(isMac ? [{ role: 'appMenu' as const }] : []),
    { role: 'editMenu' },
    {
      label: 'View',
      submenu: [{ role: 'reload' }, { role: 'toggleDevTools' }, { type: 'separator' }, { role: 'togglefullscreen' }]
    },
    { role: 'windowMenu' }
  ]
  Menu.setApplicationMenu(Menu.buildFromTemplate(template))
}

function registerIpc(): void {
  // what main was doing before a stall: every handler's channel, time and result size (stalls.ts), a pty by its program's name
  traceIpc(ipcMain, { 'pty:create': (_id: string, opts: PtyCreateOptions) => `pty:spawn ${spawnName(opts?.command)}` })
  // terminals
  // a container project's terminal starts only while its container runs: otherwise the reason (Start it), never a local shell
  ipcMain.handle('pty:create', async (e, id: string, opts: PtyCreateOptions) => {
    await readyTarget(opts?.cwd)
    return ptys.create(windowSink(e.sender), id, opts)
  })
  // write/resize/ack/kill go to whichever backend (local pty or SSH shell) owns the id
  const backend = (id: string): PtyManager | SshManager => (ssh.has(id) ? ssh : ptys)
  ipcMain.on('pty:write', (_e, id: string, data: string) => backend(id).write(id, data))
  ipcMain.on('pty:resize', (_e, id: string, cols: number, rows: number) => backend(id).resize(id, cols, rows))
  ipcMain.on('pty:ack', (_e, id: string, bytes: number) => backend(id).ack(id, bytes))
  ipcMain.on('pty:kill', (_e, id: string) => {
    ptys.kill(id)
    ssh.kill(id)
  })
  ipcMain.handle('ssh:openShell', async (e, id: string, connId: string, cols: number, rows: number) => {
    try {
      await ssh.openShell(e.sender, id, connId, cols, rows)
    } catch (err) {
      ssh.kill(id)
      throw err
    }
  })

  // filesystem
  ipcMain.handle('fs:readDir', (_e, dir: string) => readDir(dir))
  ipcMain.handle('fs:home', () => homedir())
  ipcMain.handle('fs:pickFolder', async (_e, start?: string) => {
    // without a start the OS dialog opens wherever it likes (often Downloads, or the last folder used): use home instead
    const defaultPath = start && existsSync(start) ? start : homedir()
    const r = await dialog.showOpenDialog(win!, { properties: ['openDirectory', 'createDirectory'], defaultPath })
    return r.canceled ? null : r.filePaths[0]
  })
  ipcMain.handle('fs:isDir', (_e, p: string) => {
    try {
      return isAbsolute(p) && statSync(p).isDirectory()
    } catch {
      return false
    }
  })
  ipcMain.handle('fs:existingFiles', (_e, paths: string[]) => existingFiles(paths))
  ipcMain.handle('fs:listFiles', async (_e, root: string) => ((await git.isRepo(root)) ? git.listFiles(root) : walkFiles(root)))
  ipcMain.on('fs:watch', (_e, dir: string) => watchers.watch(dir))
  ipcMain.on('fs:unwatch', (_e, dir: string) => watchers.unwatch(dir))

  // editors & OS integration
  ipcMain.handle('editors:list', () => detectEditors())
  // a WSL project's agents are the distro's: one wsl.exe call checks them all
  ipcMain.handle('agents:installed', (_e, bins: string[], folder?: string) => targets.installedAgents(Array.isArray(bins) ? bins.map(String) : [], folder ? String(folder) : undefined))
  ipcMain.handle('editors:open', (_e, id: string, target: string, line?: number, col?: number) => openInEditor(id, target, line, col))
  ipcMain.handle('editors:diff', (_e, id: string, cwd: string, base: string, path: string, oldPath?: string) => openDiffInEditor(id, cwd, base, path, oldPath))
  ipcMain.handle('editors:terminalCommand', (_e, id: string) => terminalEditorCommand(id))
  ipcMain.handle('editors:terminalGoto', (_e, id: string, file: string, line: number, kind?: ShellKind) =>
    terminalEditorGoto(id, file, line, kind === 'cmd' || kind === 'powershell' ? kind : 'posix')
  )
  ipcMain.handle('shell:reveal', (_e, p: string) => shell.showItemInFolder(p))
  ipcMain.handle('shell:openPath', (_e, p: string) => shell.openPath(p))
  // the page's clipboard API refuses while the window isn't focused; terminals copy through here
  ipcMain.handle('clipboard:write', (_e, text: string) => clipboard.writeText(String(text)))
  ipcMain.handle('clipboard:read', () => clipboard.readText())
  ipcMain.handle('shell:openExternal', (_e, url: string) => {
    if (/^https?:\/\//.test(url)) return shell.openExternal(url)
  })
  ipcMain.handle('app:openDataFolder', () => shell.openPath(app.getPath('userData')))
  ipcMain.handle('app:info', (): AppInfo => ({
    name: app.getName(),
    version: app.getVersion(),
    channel: /-beta\b/.test(app.getVersion()) ? 'beta' : 'stable',
    electron: process.versions.electron,
    chrome: process.versions.chrome,
    node: process.versions.node,
    platform: process.platform,
    arch: arch(),
    os: `${osType()} ${release()}`,
    stalls: recentStalls(),
    errors: recentErrors()
  }))
  // the window's uncaught errors: kept with main's for the diagnostics
  ipcMain.handle('app:logs', () => readLogs())
  ipcMain.handle('app:clearLogs', () => clearLogs())
  ipcMain.on('app:logError', (_e, where: unknown, message: unknown) => noteError('window', String(where).slice(0, 80), String(message)))

  // updates
  ipcMain.handle('update:status', () => updateStatus())
  ipcMain.handle('update:check', () => checkForUpdates())
  ipcMain.handle('update:install', () => installUpdate(win))
  // Missions that need you; Windows gets a drawn overlay because it has no badge count.
  ipcMain.handle('app:badge', (_e, count: number, overlay: string | null) => {
    if (process.platform === 'win32') win?.setOverlayIcon(overlay ? nativeImage.createFromDataURL(overlay) : null, count ? `${count} need you` : '')
    else app.setBadgeCount(count)
  })
  ipcMain.handle('app:focus', () => focusWindow())

  // git
  ipcMain.handle('git:branch', (_e, cwd: string) => git.gitBranch(cwd))
  ipcMain.handle('git:pickupBase', (_e, cwd: string, base?: string) => git.pickupBase(cwd, base))
  ipcMain.handle('git:head', (_e, cwd: string) => git.head(cwd))
  ipcMain.handle('git:commitsSince', (_e, cwd: string, from: string) => git.commitsSince(cwd, String(from)))
  ipcMain.handle('git:isRepo', (_e, cwd: string) => git.isRepo(cwd))
  ipcMain.handle('git:branches', (_e, cwd: string) => git.branches(cwd))
  ipcMain.handle('git:switch', (_e, cwd: string, b: string) => git.switchBranch(cwd, b))
  ipcMain.handle('git:status', (_e, cwd: string) => git.status(cwd))
  ipcMain.handle('git:fetch', (_e, cwd: string) => git.fetch(cwd))
  ipcMain.handle('git:pull', (_e, cwd: string) => git.pull(cwd))
  ipcMain.handle('git:createBranch', (_e, cwd: string, name: string, base: string, switchTo: boolean) => git.createBranch(cwd, name, base, switchTo))
  ipcMain.handle('git:worktrees', (_e, cwd: string) => git.listWorktrees(cwd))
  ipcMain.handle('git:branchList', (_e, cwd: string) => git.branchList(cwd))
  ipcMain.handle('git:remoteBranches', (_e, cwd: string) => git.remoteBranches(cwd))
  ipcMain.handle('git:addWorktree', (_e, root: string, slug: string, base: string, opts?: git.AddWorktreeOptions) => git.addWorktree(root, slug, base, opts))
  ipcMain.handle('git:pruneWorktrees', (_e, cwd: string) => git.pruneWorktrees(cwd))
  ipcMain.handle('git:worktreeStatus', (_e, wt: WorktreeInfo) => git.worktreeStatus(wt))
  ipcMain.handle('git:snapshot', (_e, root: string) => git.snapshot(String(root)))
  ipcMain.handle('git:worktreeStatuses', (_e, infos: WorktreeInfo[]) => git.worktreeStatuses(Array.isArray(infos) ? infos : []))
  ipcMain.handle('wsl:distros', () => wsl.cloneDistros())
  ipcMain.handle('wsl:home', (_e, distro: string) => wsl.distroHome(String(distro)))
  ipcMain.handle('project:target', (_e, folder: string) => {
    const f = String(folder ?? '')
    const t = targetFor(f, 'run')
    return t.kind === 'docker' ? containerProjectTarget(t.container) : wsl.projectTarget(f)
  })
  // "Run in container" (Linux): the running containers that mount the folder, its setting now, and saving or clearing it
  ipcMain.handle('project:containers', (_e, folder: string) => containersForFolder(String(folder ?? '')))
  ipcMain.handle('project:container', (_e, folder: string) => containerSettingFor(String(folder ?? ''), stores.projectTargets.get().targets))
  ipcMain.handle('project:setContainer', async (_e, folder: string, container: string | null) => {
    const f = String(folder ?? '').replace(/\/+$/, '') || '/'
    if (!f.startsWith('/')) throw new Error('Docker projects need a folder on this computer.')
    // looked up again here: only a running container that mounts the folder is saved, with its mapping and user
    const setting = container ? await containerSettingFrom(f, String(container)) : null
    const { targets } = stores.projectTargets.get()
    // "This computer" clears whichever setting the folder falls under (its own, or a parent's), so it runs here again
    const clear = setting ? f : containerSettingFor(f, targets)?.folder
    const next = Object.fromEntries(Object.entries(targets).filter(([k]) => (k.replace(/\/+$/, '') || '/') !== clear))
    stores.projectTargets.set({ targets: setting ? { ...next, [f]: setting } : next })
  })
  ipcMain.handle('project:ready', async (_e, folder: string) => void (await readyTarget(String(folder ?? ''))))
  ipcMain.handle('project:targetPaths', (_e, folder: string, paths: string[]) => targets.targetPaths(String(folder ?? ''), Array.isArray(paths) ? paths.map(String) : []))
  ipcMain.handle('git:prWorktree', (e, root: string, n: number, headSha?: string, remote?: string) =>
    git.prWorktree(root, Number(n), headSha ? String(headSha) : undefined, remote ? String(remote) : undefined, (p) => {
      if (!e.sender.isDestroyed()) e.sender.send('git:prProgress', { root, number: Number(n), ...p })
    })
  )
  ipcMain.handle('git:findPrWorktree', (_e, root: string, n: number) => git.findPrWorktree(root, Number(n)))
  ipcMain.handle('git:removePrWorktree', (_e, root: string, n: number, opts?: { discard: boolean }) => git.removePrWorktree(root, Number(n), { discard: !!opts?.discard }))
  ipcMain.handle('git:removeWorktree', (_e, wt: WorktreeInfo, opts: { deleteBranch: boolean; discard: boolean }) => git.removeWorktree(wt, opts))
  ipcMain.handle('git:graphLog', (_e, cwd: string, limit: number) => git.graphLog(cwd, limit))
  ipcMain.handle('git:showCommit', (_e, cwd: string, sha: string) => git.showCommit(cwd, sha))
  ipcMain.handle('git:diff', (_e, cwd: string, base: string) => git.diff(cwd, base))
  ipcMain.handle('git:uses', (_e, cwd: string, names: string[]) => git.uses(cwd, Array.isArray(names) ? names.map(String) : []))
  ipcMain.handle('git:changedFiles', (_e, cwd: string, base: string) => git.changedFiles(cwd, String(base)))
  ipcMain.handle('git:diffStat', (_e, cwd: string, base: string) => git.diffStat(cwd, base))
  ipcMain.handle('git:commitAll', (_e, cwd: string, msg: string) => git.commitAll(cwd, msg))
  ipcMain.handle('git:merge', (_e, repo: string, branch: string, into?: string) => git.merge(repo, String(branch), into ? String(into) : undefined))
  ipcMain.handle('git:baseMoved', (_e, cwd: string, base: string) => git.baseMoved(cwd, String(base)))
  ipcMain.handle('git:mergeBaseInto', (_e, cwd: string, ref: string) => git.mergeBaseInto(cwd, String(ref)))
  ipcMain.handle('git:push', (_e, cwd: string, branch: string) => git.push(cwd, branch))
  ipcMain.handle('git:pushAndPr', (_e, cwd: string, branch: string, base: string, title: string, body?: string) => git.pushAndCreatePr(cwd, branch, base, title, body))
  // New project → Clone: one git clone per id, its output pushed to the window as it comes; cancel kills it
  const clones = new Map<string, AbortController>()
  ipcMain.handle('git:cloneTarget', (_e, parent: string, name: string) => git.cloneTarget(String(parent), String(name)))
  // New project → Start from scratch: an empty folder for the agent, and the result it leaves there
  ipcMain.handle('newProject:create', (_e, dest: string) => createProjectFolder(String(dest)))
  ipcMain.handle('newProject:result', (_e, root: string) => readNewProjectResult(String(root)))
  ipcMain.handle('git:clone', async (e, id: string, url: string, dest: string) => {
    if (!isAbsolute(String(dest))) throw new Error('The folder to clone into must be a full path.')
    const ac = new AbortController()
    clones.set(id, ac)
    try {
      await git.cloneRepo(String(url), String(dest), (text) => !e.sender.isDestroyed() && e.sender.send('git:cloneOutput', id, text), ac.signal)
    } finally {
      clones.delete(id)
    }
  })
  ipcMain.handle('git:cloneCancel', (_e, id: string) => clones.get(id)?.abort())

  // missions (Claude Code hooks)
  // for the mission's folder: a WSL project's agent reaches the app through interop, with the distro's paths
  ipcMain.handle('missions:hookInfo', (_e, folder?: string) => targets.missionHookInfo(folder ? String(folder) : undefined))
  // Claude writes its last reply to the transcript about when the Stop hook fires; the renderer reads it
  // again a moment later, so a reply written just after the hook isn't lost
  // (a container's own transcript through docker exec, by the mission's folder)
  ipcMain.handle('missions:lastReply', (_e, path: string, cwd?: string) => {
    const known = knownTranscripts.has(path) || stores.missions.get().missions.some((m) => m.transcriptPath === path)
    return known ? targets.lastReplyFor(String(path), cwd ? String(cwd) : undefined) : undefined
  })
  // a brief too long for a command line is handed over as a file the agent reads, named as the agent sees it
  ipcMain.handle('missions:briefFile', (_e, id: string, text: string, folder?: string) =>
    targets.writeBriefFile(app.getPath('userData'), String(id), String(text), folder ? String(folder) : undefined)
  )

  // Claude assets
  ipcMain.handle('claude:assets', (_e, root: string | null) => listClaudeAssets(root))
  ipcMain.handle('claude:createSkill', (_e, scope: 'user' | 'project', root: string | null, name: string, desc: string, body: string) => createSkill(scope, root, name, desc, body))
  ipcMain.handle('claude:mcpList', (_e, cwd: string) => listMcpServers(cwd))

  // sldev's own skills and the drafts agents leave in .sldev/drafts
  ipcMain.handle('sldevSkills:state', (_e, root: string) => skillsState(root))
  ipcMain.handle('sldevSkills:install', (_e, root: string, overwrite: string[]) => installSkills(root, overwrite))
  ipcMain.handle('sldevSkills:drafts', (_e, root: string) => listDrafts(root))
  ipcMain.handle('sldevSkills:settle', (_e, root: string, name: string, ok: boolean) => settleDraft(root, name, ok))

  // GitHub
  ipcMain.handle('gh:repo', (_e, cwd: string) => gh.repoInfo(cwd))
  ipcMain.handle('gh:workflows', (_e, cwd: string) => gh.listWorkflows(cwd))
  ipcMain.handle('gh:runs', (_e, cwd: string, wf?: string) => gh.listRuns(cwd, wf))
  ipcMain.handle('gh:inputs', (_e, cwd: string, path: string) => gh.workflowInputs(cwd, path))
  ipcMain.handle('gh:dispatch', (_e, cwd: string, id: number, ref: string, inputs: Record<string, string>) => gh.dispatchWorkflow(cwd, id, ref, inputs))
  ipcMain.handle('gh:rerun', (_e, cwd: string, runId: number, failed: boolean) => gh.rerun(cwd, runId, failed))
  ipcMain.handle('gh:cancel', (_e, cwd: string, runId: number) => gh.cancelRun(cwd, runId))
  ipcMain.handle('gh:pr', (_e, cwd: string) => gh.currentPr(cwd))
  ipcMain.handle('gh:prReview', (_e, cwd: string, n: number) => gh.prReview(cwd, n))
  ipcMain.handle('gh:stats', (_e, cwd: string) => gh.repoStats(cwd))
  ipcMain.handle('gh:activity', (_e, cwd: string, days: number) => gh.repoActivity(cwd, days))
  ipcMain.handle('gh:issues', (_e, cwd: string, label?: string) => gh.listIssues(cwd, label))
  ipcMain.handle('tracker:list', (_e, cwd: string, labels: string[]) => gh.trackedIssues(cwd, labels.map(String)))
  ipcMain.handle('tracker:ensureLabels', (_e, cwd: string, labels: Array<{ name: string; color: string; description: string }>) => gh.ensureLabels(cwd, labels))
  ipcMain.handle('tracker:setStatus', (_e, cwd: string, n: number, add: string, remove: string[]) => gh.setIssueStatus(cwd, Number(n), String(add), remove.map(String)))
  ipcMain.handle('tracker:comment', (_e, cwd: string, n: number, body: string) => gh.commentIssue(cwd, Number(n), String(body)))
  ipcMain.handle('tracker:create', (_e, cwd: string, title: string, body: string, label: string) => gh.createIssue(cwd, String(title), String(body), String(label)))
  ipcMain.handle('tracker:titles', (_e, cwd: string) => gh.openIssueTitles(cwd))
  ipcMain.handle('tracker:open', (_e, cwd: string, numbers: number[]) => gh.openIssues(cwd, numbers.map(Number)))
  ipcMain.handle('gh:prState', (_e, cwd: string, n: number) => gh.prState(cwd, Number(n)))
  ipcMain.handle('gh:ship', (_e, cwd: string, branch: string) => gh.shipStatus(cwd, String(branch)))
  ipcMain.handle('gh:prShip', (_e, cwd: string, n: number) => gh.prShip(cwd, Number(n)))
  ipcMain.handle('gh:postReview', (_e, cwd: string, n: number, payload: ReviewPayload) => gh.postPrReview(cwd, Number(n), payload))
  ipcMain.handle('gh:mergePr', (_e, cwd: string, n: number, method: MergeMethod, headSha: string, auto: boolean) => gh.mergePr(cwd, Number(n), method, String(headSha), !!auto))
  ipcMain.handle('gh:prForBranch', (_e, cwd: string, branch: string) => gh.prForBranch(cwd, String(branch)))
  ipcMain.handle('gh:prs', (_e, cwd: string) => gh.openPrs(cwd))
  ipcMain.handle('gh:prDetail', (_e, cwd: string, n: number) => gh.prDetail(cwd, Number(n)))
  ipcMain.handle('gh:repoList', () => gh.repoList(homedir()))
  // New project → Create repository on GitHub: owners and the push plan for the dialog; creating only on its click
  ipcMain.handle('gh:repoOwners', () => gh.listRepoOwners())
  ipcMain.handle('gh:repoPushPlan', (_e, dir: string) => gh.repoPushPlan(String(dir)))
  ipcMain.handle('gh:createRepo', (_e, req: CreateRepoRequest) => gh.createRepo(req))
  ipcMain.handle('gh:prComments', (_e, cwd: string, n: number) => gh.prComments(cwd, n))

  // notes
  ipcMain.handle('notes:list', (_e, scope: string | null) => notes.listNotes(scope))
  ipcMain.handle('notes:create', (_e, scope: string | null, title: string) => notes.createNote(scope, title))
  ipcMain.handle('notes:read', (_e, p: string) => notes.readNote(p))
  ipcMain.handle('notes:write', (_e, p: string, text: string) => notes.writeNote(p, text))
  ipcMain.handle('notes:delete', (_e, p: string) => notes.deleteNote(p))
  ipcMain.handle('notes:openFolder', (_e, scope: string | null) => notes.openNotesFolder(scope))
  // specs: the project's .sldev/specs files (docs/github-tracker.md, G2)
  ipcMain.handle('specs:list', (_e, root: string) => specs.listSpecs(root))
  ipcMain.handle('specs:read', (_e, root: string, p: string) => specs.readSpec(root, p))
  ipcMain.handle('specs:write', (_e, root: string, p: string, text: string) => specs.writeSpec(root, p, text))
  ipcMain.handle('specs:create', (_e, root: string, title: string, text?: string) => specs.createSpec(root, title, text))
  ipcMain.handle('specs:remove', async (_e, root: string, p: string) => {
    await specs.readSpec(root, p) // throws for anything outside .sldev/specs
    await shell.trashItem(p)
  })

  // agent profiles (project scope; user profiles live in settings)
  ipcMain.handle('profiles:list', (_e, root: string) => profiles.listProfiles(root))
  ipcMain.handle('profiles:save', (_e, root: string, p: AgentProfile) => profiles.saveProfile(root, p))
  ipcMain.handle('profiles:installTeam', (_e, root: string, team: string) => profiles.installTeam(root, team))
  ipcMain.handle('profiles:remove', (_e, root: string, path: string) => profiles.removeProfile(root, path, (p) => shell.trashItem(p)))
  ipcMain.handle('memory:info', (_e, root: string) => memory.memoryInfo(root))
  ipcMain.handle('memory:ensure', (_e, root: string) => memory.ensureMemory(root))
  ipcMain.handle('memory:remember', (_e, root: string, note: string, source: string, paths?: string[]) => memory.remember(root, note, source, paths))
  ipcMain.handle('memory:forget', (_e, root: string, line: number, expect: string) => memory.forget(root, line, expect))
  ipcMain.handle('context:list', (_e, root: string) => context.list(root))
  ipcMain.handle('context:search', (_e, root: string, text: string, limit?: number) => context.search(root, text, limit))
  ipcMain.handle('context:rebuild', (_e, root: string) => context.ensureIndex(root, true))
  ipcMain.handle('context:pin', (_e, root: string, path: string, note?: string) => context.pin(root, path, note))
  ipcMain.handle('context:unpin', (_e, root: string, path: string) => context.unpin(root, path))
  ipcMain.handle('context:installMapSkill', (_e, root: string) => context.installMapSkill(root))
  ipcMain.handle('diagram:code', (_e, root: string, depth: number, language?: string) => diagram.codeGraph(root, Number(depth) || 2, typeof language === 'string' ? language : undefined))
  ipcMain.handle('diagram:structure', (_e, root: string, depth: number) => diagram.structure(root, Number(depth) || 2))
  ipcMain.handle('diagram:schema', (_e, root: string) => diagram.schemaGraph(root))
  ipcMain.handle('kinds:list', (_e, root: string | null) => missionKinds.listKinds(root, userData()))
  ipcMain.handle('kinds:create', (_e, scope: 'project' | 'user', root: string | null, name: string, text: string) => missionKinds.createKind(userData(), scope, root, name, text))
  ipcMain.handle('usage:tokens', (_e, reqs: UsageRequest[]) => missionTokens(reqs, { codex: targets.codexWhere, claude: targets.claudeWhere }))
  ipcMain.handle('evals:list', (_e, root: string) => evals.listEvals(root))
  ipcMain.handle('evals:save', (_e, root: string, slug: string, text: string) => evals.saveEval(root, slug, text))
  ipcMain.handle('evals:write', (_e, p: string, text: string) => evals.writeEval(p, text))
  ipcMain.handle('evals:check', (_e, cwd: string, command: string, timeoutMs: number) => evals.runCheck(cwd, command, timeoutMs))
  ipcMain.handle('evals:prompts', (_e, root: string) => evals.listPrompts(root))
  ipcMain.handle('evals:savePrompt', (_e, root: string, slug: string, text: string) => evals.savePrompt(root, slug, text))
  ipcMain.handle('board:readFile', (_e, root: string) => boardFile.readBoardFile(root))
  ipcMain.handle('board:writeFile', (_e, root: string, text: string) => boardFile.writeBoardFile(root, text))
  ipcMain.handle('factory:recipes', (_e, root: string) => factory.listRecipes(root))
  ipcMain.handle('factory:saveRecipe', (_e, root: string, slug: string, text: string) => factory.saveRecipe(root, slug, text))
  ipcMain.handle('factory:prepare', (_e, dir: string) => factory.prepareRunDir(dir))
  ipcMain.handle('factory:read', (_e, p: string) => factory.readRunFile(p))
  ipcMain.handle('factory:write', (_e, p: string, text: string) => factory.writeRunFile(p, text))
  ipcMain.handle('factory:copy', (_e, from: string, to: string) => factory.copyRunFile(from, to))
  ipcMain.handle('factory:setupPlan', (_e, dir: string, command: string | false | undefined) => factory.setupPlan(dir, command))
  ipcMain.handle('factory:readSeed', (_e, root: string, p: string) => factory.readSeedFile(root, p))
  ipcMain.handle('factory:setup', (_e, dir: string, command: string) => factory.runSetup(dir, command))
  ipcMain.handle('factory:writeRecipe', (_e, p: string, text: string) => factory.writeRecipe(p, text))
  ipcMain.handle('factory:deleteRecipe', (_e, p: string) => factory.deleteRecipe(p, (x) => shell.trashItem(x)))
  ipcMain.handle('factory:exportRecipe', async (_e, fileName: string, text: string) => {
    const r = await dialog.showSaveDialog(win!, {
      title: 'Export recipe',
      defaultPath: join(app.getPath('downloads'), basename(fileName)),
      filters: [{ name: 'sldev-io recipe', extensions: ['yml', 'yaml'] }]
    })
    if (r.canceled || !r.filePath) return null
    writeFileSync(r.filePath, text)
    return r.filePath
  })
  ipcMain.handle('factory:importRecipeFile', async () => {
    const r = await dialog.showOpenDialog(win!, { title: 'Import recipe', properties: ['openFile'], filters: [{ name: 'Recipe', extensions: ['yml', 'yaml', 'txt'] }, { name: 'All files', extensions: ['*'] }] })
    return r.canceled || !r.filePaths[0] ? null : factory.readImportFile(r.filePaths[0])
  })
  ipcMain.handle('rules:state', (_e, root: string) => rules.rulesState(root))
  ipcMain.handle('rules:create', (_e, root: string) => rules.createRules(root))
  ipcMain.handle('rules:target', (_e, root: string, id: string, on: boolean) => rules.setRuleTarget(root, id, on))
  ipcMain.handle('rules:sync', (_e, root: string, overwrite: string[]) => rules.syncRules(root, overwrite))
  ipcMain.handle('profiles:export', (_e, root: string, p: AgentProfile, target: profiles.ExportTarget) => profiles.exportProfile(root, p, target))

  // credentials & SSH
  ipcMain.handle('vault:status', () => vault.vaultStatus())
  ipcMain.handle('vault:list', () => vault.listCredentials())
  ipcMain.handle('vault:save', (_e, input: CredentialInput) => vault.saveCredential(input))
  ipcMain.handle('vault:delete', (_e, id: string) => vault.deleteCredential(id))
  ipcMain.handle('ssh:importConfig', () => importSshConfig(stores.connections.get().connections))
  ipcMain.handle('ssh:connected', () => ssh.connectedIds())
  ipcMain.handle('ssh:ping', (_e, host: string, port: number) => pingHost(host, port))
  ipcMain.handle('ssh:disconnect', (_e, connId: string) => ssh.disconnect(connId))
  ipcMain.handle('ssh:home', (e, connId: string) => ssh.home(e.sender, connId))
  ipcMain.handle('ssh:list', (e, connId: string, path: string) => ssh.list(e.sender, connId, path))
  ipcMain.handle('ssh:download', (e, connId: string, path: string) => ssh.download(e.sender, connId, path))
  ipcMain.handle('ssh:forwards', () => ssh.activeForwards())
  ipcMain.handle('ssh:startForward', (e, connId: string, fwd: PortForward) => ssh.startForward(e.sender, connId, fwd))
  ipcMain.handle('ssh:stopForward', (_e, connId: string, fwdId: string) => ssh.stopForward(connId, fwdId))

  // docker
  ipcMain.handle('docker:list', () => listContainers())
  ipcMain.handle('docker:action', (_e, id: string, action: DockerAction) => containerAction(id, action))
  ipcMain.handle('docker:startByName', (_e, name: string) => startContainer(String(name ?? '')))

  // persistence
  ipcMain.handle('settings:get', () => settings.get())
  ipcMain.handle('settings:set', (_e, patch: Partial<AppSettings>) => {
    const next = settings.set(patch)
    if ('shell' in patch) setShellOverride(next.shell)
    if ('globalHotkey' in patch) registerHotkey(next.globalHotkey)
    if ('phone' in patch) phone.phoneSettingsChanged()
    return next
  })
  // Settings → Phone. The window writes channel secrets but never reads them back.
  ipcMain.handle('phone:status', () => phone.phoneStatus())
  ipcMain.handle('phone:setSecret', (_e, channel: PhoneChannel, value: string | null) => phone.setPhoneSecret(channel, value))
  ipcMain.handle('phone:pairCode', () => phone.newPairCode())
  ipcMain.handle('phone:unpair', async () => (await phone.unpair(), phone.phoneStatus()))
  ipcMain.handle('phone:test', (_e, channel: PhoneChannel) => phone.testPhone(channel))
  ipcMain.on('phone:alert', (_e, a: PhoneAlert) => phone.phoneAlert(a))
  // Settings → Appearance changed, or the OS did under "Match system": the renderer sends the theme it now shows
  ipcMain.on('window:appearance', (e, theme: ResolvedTheme, rawZoom: number) => {
    const w = BrowserWindow.fromWebContents(e.sender)
    if (!w || w.isDestroyed()) return
    const colors = WINDOW_COLORS[theme === 'light' ? 'light' : 'dark']
    const zoom = clampZoom(rawZoom)
    e.sender.setZoomFactor(zoom)
    w.setBackgroundColor(colors.background)
    if (!isMac) w.setTitleBarOverlay({ color: colors.background, symbolColor: colors.symbol, height: titleBarHeight(zoom) })
  })
  ipcMain.handle('layout:load', () => layout.get().layout)
  ipcMain.handle('layout:save', (_e, data: unknown) => void layout.set({ layout: data }))
  ipcMain.handle('store:get', (_e, name: keyof StoreFiles) => (Object.hasOwn(stores, name) ? stores[name].get() : null))
  ipcMain.handle('store:set', (_e, name: keyof StoreFiles, data: object) => {
    if (Object.hasOwn(stores, name)) (stores[name] as JsonStore<object>).set(data)
  })

  // runtimes
  ipcMain.handle('runtimes:detect', (_e, root: string) => detectRuntimes(root))
  ipcMain.handle('runtimes:scripts', (_e, dir: string) => detectScripts(dir))

  // first-run setup check
  ipcMain.handle('setup:check', (_e, reloadEnv: boolean) => checkSetup(!!reloadEnv))
}

app.whenReady().then(async () => {
  if (!onlyCopy) return
  watchMainLoop()
  watchMainErrors()
  void pruneLogs()
  settings = new JsonStore(userData(), 'settings', DEFAULT_SETTINGS)
  layout = new JsonStore<{ layout: unknown }>(userData(), 'layout', { layout: null })
  stores = {
    tasks: new JsonStore<StoreFiles['tasks']>(userData(), 'tasks', { tasks: [] }),
    runtimes: new JsonStore<StoreFiles['runtimes']>(userData(), 'runtimes', { custom: {} }),
    missions: new JsonStore<StoreFiles['missions']>(userData(), 'missions', { missions: [] }),
    connections: new JsonStore<StoreFiles['connections']>(userData(), 'connections', { connections: [] as SshConnection[] }),
    factoryRuns: new JsonStore<StoreFiles['factoryRuns']>(userData(), 'factory-runs', { runs: [] }),
    automations: new JsonStore<StoreFiles['automations']>(userData(), 'automations', { automations: [] }),
    savedMissions: new JsonStore<StoreFiles['savedMissions']>(userData(), 'saved-missions', { saved: [] }),
    board: new JsonStore<StoreFiles['board']>(userData(), 'board', { items: [], settings: [] }),
    evals: new JsonStore<StoreFiles['evals']>(userData(), 'evals', { runs: [] }),
    prReviews: new JsonStore<StoreFiles['prReviews']>(userData(), 'prReviews', { reviews: [] }),
    projectTargets: new JsonStore<StoreFiles['projectTargets']>(userData(), 'project-targets', { targets: {} })
  }
  vault.initVault()
  context.initContext(app.getPath('userData'))
  setShellOverride(settings.get().shell)
  // which target each folder's processes run in: a folder set to run in a container (Linux) runs the project there and
  // its git/gh here; otherwise from its path: a WSL 2 distro's folder runs there, the rest locally
  setTargetResolver(containerResolver(() => stores.projectTargets.get().targets, pathResolver(wsl.knownVersions)))
  startUpdateChecks((s) => win?.webContents.send('update:changed', s))
  // a distro that is starting (its PATH read timed out), came up or didn't: the window shows the wait and refreshes the hint
  wsl.onDistroState((distro, state) => win?.webContents.send('wsl:distro', { distro, state }))
  // Lead tools start and watch missions, and a suggested issue needs the board's link to GitHub: the window owns
  // both, so ask it and wait for the answer
  const askWindow = (channel: 'lead' | 'suggest', timeout: number) => {
    const asks = new Map<string, (r: { text?: string; error?: string }) => void>()
    ipcMain.on(`${channel}:reply`, (_e, id: string, r: { text?: string; error?: string }) => {
      asks.get(id)?.(r)
      asks.delete(id)
    })
    return (r: { mission: string; tool: string; args: Record<string, unknown> }): Promise<{ text?: string; error?: string }> =>
      new Promise((done) => {
        const wc = win?.webContents
        if (!wc || wc.isDestroyed()) return done({ error: 'The sldev-io window is closed.' })
        const id = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`
        asks.set(id, done)
        wc.send(`${channel}:request`, { id, mission: r.mission, tool: r.tool, args: r.args })
        setTimeout(() => asks.delete(id) && done({ error: 'sldev-io did not answer in time. Try again.' }), timeout)
      })
  }
  const askLead = askWindow('lead', 170_000)
  // under the MCP server's 20 s for ordinary tools: gh lists the open issues, then creates one
  const askSuggest = askWindow('suggest', 18_000)
  // the phone channel's commands act on missions and terminals, which the window owns: same round trip as the Lead's
  const phoneAsks = new Map<string, (r: PhoneReply) => void>()
  ipcMain.on('phone:reply', (_e, id: string, r: PhoneReply) => {
    phoneAsks.get(id)?.(r)
    phoneAsks.delete(id)
  })
  const askPhone = (r: PhoneRequest): Promise<PhoneReply> =>
    new Promise((done) => {
      const wc = win?.webContents
      if (!wc || wc.isDestroyed()) return done({ text: 'The sldev-io window is closed.', error: true })
      const id = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`
      phoneAsks.set(id, done)
      wc.send('phone:request', { id, request: r })
      setTimeout(() => phoneAsks.delete(id) && done({ text: 'sldev-io did not answer in time. Try again.', error: true }), 30_000)
    })
  void phone.initPhone({
    settings: () => phoneSettings(settings.get().phone),
    ask: askPhone,
    // the e2e harness focuses the window for every screenshot; it sets SLDEV_E2E_AWAY to test alerts as if you were away
    focused: () => !process.env.SLDEV_E2E_AWAY && !!win && !win.isDestroyed() && win.isFocused(),
    blurredAt: () => (process.env.SLDEV_E2E_AWAY ? 1 : blurredAt),
    stageWaits: (s) => stillWaits(stores.factoryRuns.get().runs, s),
    missionStatus: (id) => stores.missions.get().missions.find((m) => m.id === id)?.status,
    ids: () => ({ missions: stores.missions.get().missions.map((m) => m.id), saved: stores.savedMissions.get().saved.map((m) => m.id) })
  })
  const toWindow = (channel: string) => (e: unknown): void => {
    const wc = win?.webContents
    if (wc && !wc.isDestroyed()) wc.send(channel, e)
  }
  await startHookServer({
    dir: userData(),
    node: process.execPath,
    onHook: toWindow('mission:hook'),
    // an agent in a WSL distro names the distro's files: stored and read as host paths
    mapPath: (mission, p) => {
      const m = stores.missions.get().missions.find((x) => x.id === mission)
      return m ? targets.hostPathFor(m.cwd, p) : p
    },
    mcp: {
      missions: () => stores.missions.get().missions,
      send: toWindow('mission:mcp'),
      board: () => stores.board.get().items,
      lead: askLead,
      suggest: askSuggest,
      paths: { toTarget: (m, p) => targets.targetPathFor(m.cwd, p), toHost: (m, p) => targets.hostPathFor(m.cwd, p) }
    }
  })
  // a container project's agents report through files: follow them from now on
  targets.watchContainerMailboxes()
  // long briefs of missions deleted since (nothing else removes them)
  void targets.sweepBriefFiles(app.getPath('userData'), (id) => stores.missions.get().missions.some((m) => m.id === id)).catch(() => 0)
  await loadShellEnv()
  buildMenu()
  registerIpc()
  createWindow()
  registerHotkey(settings.get().globalHotkey)
  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow()
  })
  // started again while running: show the window that's already there
  app.on('second-instance', () => (BrowserWindow.getAllWindows().length === 0 ? createWindow() : focusWindow()))
})

function registerHotkey(accel: string | null): void {
  globalShortcut.unregisterAll()
  if (!accel) return
  try {
    globalShortcut.register(accel, () => {
      if (!win) return createWindow()
      if (win.isFocused()) win.hide()
      else {
        win.show()
        win.focus()
      }
    })
  } catch {
    // invalid accelerator or unsupported (e.g. some Wayland sessions)
  }
}

app.on('will-quit', () => globalShortcut.unregisterAll())

app.on('before-quit', () => {
  phone.stopPhone()
  ptys.killAll()
  ssh.disconnectAll()
  vault.flushVault()
  context.closeContext()
  settings?.flush()
  layout?.flush()
  if (stores) Object.values(stores).forEach((s) => s.flush())
})

app.on('window-all-closed', () => {
  if (!isMac) app.quit()
})
