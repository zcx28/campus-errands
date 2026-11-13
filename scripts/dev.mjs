import { spawn } from 'node:child_process'

const npm = process.platform === 'win32' ? 'npm.cmd' : 'npm'
const processes = ['dev:api', 'dev:h5'].map(script =>
  spawn(npm, ['run', script], { stdio: 'inherit', detached: process.platform !== 'win32' })
)
let stopping = false
function stop(code) {
  if (stopping) return
  stopping = true
  for (const child of processes) {
    if (!child.pid || child.exitCode !== null) continue
    try {
      if (process.platform === 'win32') child.kill()
      else process.kill(-child.pid, 'SIGTERM')
    } catch (error) {
      if (error.code !== 'ESRCH') console.error(error)
    }
  }
  process.exitCode = code
}
for (const child of processes) {
  child.on('error', error => {
    console.error(error)
    stop(1)
  })
  child.on('exit', code => stop(code ?? 1))
}
process.on('SIGINT', () => stop(0))
process.on('SIGTERM', () => stop(0))
