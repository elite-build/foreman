import { useEffect, useState } from 'react'

export function App() {
  const [version, setVersion] = useState('')
  useEffect(() => {
    void window.api.info().then((info) => setVersion(info.version))
  }, [])
  return (
    <main>
      <h1>Factory Electron app</h1>
      <p>Replace this window with the app.</p>
      <p data-testid="version">{version ? `Version ${version}` : ''}</p>
    </main>
  )
}
