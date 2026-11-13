import { readFile, writeFile } from 'node:fs/promises'

const configPath = new URL('../dist/build/mp-weixin/project.config.json', import.meta.url)
const config = JSON.parse(await readFile(configPath, 'utf8'))
const appId = process.env.CAMPUS_WECHAT_APP_ID || 'touristappid'
if (appId !== 'touristappid' && !/^wx[0-9a-f]{16}$/i.test(appId)) {
  throw new Error('CAMPUS_WECHAT_APP_ID 不是有效的小程序 AppID')
}
if (appId !== 'touristappid' && !/^https:\/\//.test(process.env.VITE_CAMPUS_API_ORIGIN || '')) {
  throw new Error('正式 AppID 构建需要 VITE_CAMPUS_API_ORIGIN 使用 HTTPS')
}
Object.assign(config, {
  appid: appId,
  projectname: '深易拿 · 校园代拿',
  setting: { ...config.setting, urlCheck: appId !== 'touristappid' }
})
await writeFile(configPath, JSON.stringify(config, null, 2) + '\n')
