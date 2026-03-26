module.exports = {
  packagerConfig: {
    asar: true,
    appBundleId: 'com.zhangzp.electronloginapp',
    executableName: 'electron-login-app'
  },
  makers: [
    {
      name: '@electron-forge/maker-zip',
      platforms: ['darwin']
    },
    {
      name: '@electron-forge/maker-dmg',
      platforms: ['darwin']
    },
    {
      name: '@electron-forge/maker-squirrel',
      platforms: ['win32'],
      config: {
        name: 'ElectronLoginApp',
        authors: 'zhangzp',
        description: 'A secure Electron login page demo built with Electron Forge.'
      }
    }
  ]
}
