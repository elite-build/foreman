// Waits for the app under test, which runs in a container of its own (its address is BASE_URL), to answer. Any HTTP answer counts;
// what the app answers is for the tests to judge. Foreman's file, run by the judge: nothing the candidate wrote.
export default async function waitForApp(): Promise<void> {
  const url = process.env['BASE_URL']
  if (!url) throw new Error('BASE_URL is not set: the judge was started without an app to test.')
  const deadline = Date.now() + 60_000
  let last = ''
  while (Date.now() < deadline) {
    try {
      await fetch(url, { signal: AbortSignal.timeout(3000) })
      return
    } catch (e) {
      last = e instanceof Error ? e.message : String(e)
    }
    await new Promise((resolve) => setTimeout(resolve, 250))
  }
  throw new Error(`The app did not answer at ${url} within 60 seconds (${last}).`)
}
