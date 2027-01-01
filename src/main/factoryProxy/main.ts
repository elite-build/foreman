// The entry of the egress proxy's bundle (docs/research/software-factory-impl.md §5.1). The loader in the container
// (factoryEgress.ts PROXY_LOADER) leaves the configuration, key included, on globalThis and imports this file; it takes it
// from there at once and deletes it, so nothing that runs later can read it.
import { configProblems, realIo, startProxy, type ProxyConfig } from './proxy'

const holder = globalThis as { __foremanProxy?: ProxyConfig }
const config = holder.__foremanProxy
delete holder.__foremanProxy

const problems = config ? configProblems(config) : ['no configuration was given']
if (!config || problems.length) {
  process.stderr.write(`The factory proxy can't start: ${problems.join('; ')}\n`)
  process.exit(2)
}

const proxy = await startProxy(config, realIo())
// `docker stop`: open requests are charged whole and written to the ledger before the process ends.
const stop = (): void => void proxy.close().finally(() => process.exit(0))
process.once('SIGTERM', stop)
process.once('SIGINT', stop)
