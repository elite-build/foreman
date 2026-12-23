import { defineConfig } from 'electron-vite'
import react from '@vitejs/plugin-react'
import { thirdPartyPackages } from './scripts/third-party-packages.mjs'

// Each build lists the packages it inlined, for the installer's third-party notices (docs/dependency-licenses.md).
export default defineConfig({
  main: {
    plugins: [thirdPartyPackages()],
    // cli is the `foreman` command (bin/foreman.mjs); it runs in plain Node, outside Electron.
    // sttHelper is the speech-to-text helper (speech/sttHelper.ts): Foreman's own binary in Node mode runs it, so it needs a file of its own.
    // sandboxHost and sandboxAttach run in plain Node inside a cloud workspace's sandbox (agentHost/sandbox*.ts).
    // factoryProxy is the software factory's egress proxy (factoryProxy/main.ts): one file of Node built-ins that main sends into a container over stdin.
    build: {
      rolldownOptions: {
        input: {
          index: 'src/main/index.ts',
          cli: 'src/cli/index.ts',
          // The MCP bridge alone (src/cli/bridgeMain.ts): the app starts one per agent turn, so it leaves out the rest of the CLI.
          bridge: 'src/cli/bridgeMain.ts',
          // The native-messaging host for Foreman for Chrome (src/cli/browserHostMain.ts), started by Chrome, alone like the bridge.
          browserHost: 'src/cli/browserHostMain.ts',
          cursorWorker: 'src/main/cursorWorker.ts',
          sttHelper: 'src/main/speech/sttHelper.ts',
          sandboxHost: 'src/main/agentHost/sandboxHost.ts',
          sandboxAttach: 'src/main/agentHost/sandboxAttach.ts',
          factoryProxy: 'src/main/factoryProxy/main.ts'
        }
      }
    }
  },
  preload: {
    plugins: [thirdPartyPackages()],
    // Sandboxed preload scripts must be CommonJS.
    build: { rolldownOptions: { output: { format: 'cjs', entryFileNames: '[name].cjs' } } }
  },
  renderer: {
    plugins: [react(), thirdPartyPackages()],
    // In a Foreman workspace, serve from its reserved port block: Vite's default 5173 can fall inside a range Windows reserves (Hyper-V/WinNAT), which fails with EACCES.
    server: { port: Number(process.env.FOREMAN_PORT) || undefined }
  }
})
