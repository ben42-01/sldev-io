# Security

## Reporting a problem

Please don't put the details of a vulnerability in a public issue. Open an
[issue](https://github.com/ben42-01/sldev-io/issues) that only says you have a security report, and we'll agree on a private way
to send it.

## Known scanner findings

### OX Radar: "Background loop that runs commands received from a remote server" (`sldev-cli` 0.6.9)

**Our assessment: false positive.** No server can choose what this code runs. Checked on 2026-12-28 against the published file.

[OX Radar](https://www.ox.security/ox-radar/npm/sldev-cli/) reports this rule as high severity at `dist/sldev.mjs:2749`. That line is
the `execFile` call in `exec()` ([`src/main/exec.ts`](src/main/exec.ts)), the CLI's one helper for running a program and reading its output.

- **The program is always fixed.** Every call to that helper in 0.6.9 names `git`, `gh` (GitHub's CLI) or `just` in the code. No
  downloaded value picks the program, and arguments are passed as a list, without a shell.
- **The CLI does poll, but it doesn't run the answer.** While the workflows view (`Ctrl-b w`) is open, it runs `gh run list` every
  15 seconds and displays the result. If you press a key to open or re-run one of those runs, its id goes to `gh` as an argument.
- **Its only direct internet request is the update check:** at most once a day, to the npm registry. The answer has to be a version number and is
  only compared, stored and displayed. *Update now* runs a fixed `npm install -g sldev-cli@latest`, and only when you choose it.

OX's description of the rule says normal tools "run a fixed command, or pass server data to a fixed program as an argument". That is
what this code does.

This is about that finding only. sldev's job is to start coding agents and the commands you give it, with your user's permissions.
It is not a sandbox for them.

To check it yourself:

```bash
mkdir sldev-check && cd sldev-check
npm pack sldev-cli@0.6.9 && tar xzf sldev-cli-0.6.9.tgz
sha256sum package/dist/sldev.mjs   # 9b568b59f9b2cc57edc4443f8154e24867c025dbf8c41fca1f5382a347330969
sed -n '2734,2760p' package/dist/sldev.mjs                                  # the flagged helper
grep -nE '\b(exec|run|git|gh)\(' package/dist/sldev.mjs | grep -v '\.exec('  # its callers (a few database calls too)
grep -nE 'fetchFn|registry\.npmjs' package/dist/sldev.mjs                   # the update check
```
