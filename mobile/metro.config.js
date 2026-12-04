// The app imports the desktop's API types and a few pure helpers from ../src/shared (docs/decisions.md, 2026-11-25).
// Metro has to see that folder to bundle the helpers; type-only imports are erased and need nothing.
const path = require('node:path')
const { getDefaultConfig } = require('expo/metro-config')

const config = getDefaultConfig(__dirname)
const shared = path.resolve(__dirname, '../src/shared')
config.watchFolders = [...(config.watchFolders ?? []), shared]
config.resolver.extraNodeModules = { ...(config.resolver.extraNodeModules ?? {}), '@shared': shared }
module.exports = config
