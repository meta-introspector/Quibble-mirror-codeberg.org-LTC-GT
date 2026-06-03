import { createServer as createNetServer } from 'node:net'

/**
 * Finds the first available TCP port starting from startPort, scanning up to 20 ports.
 * If the PORT env var is set, returns startPort immediately without scanning.
 * Throws if no open port is found in the range.
 */
export async function findOpenPort (startPort: number) {
  if (process.env.PORT) return startPort

  for (let port = startPort; port < startPort + 20; port++) {
    const available = await canListen(port)
    if (available) return port
  }

  throw new Error(`Could not find open port in range ${startPort}-${startPort + 19}`)
}

function canListen (port: number) {
  return new Promise((resolve, reject) => {
    const probe = createNetServer()

    probe.once('error', (err: NodeJS.ErrnoException) => {
      probe.close()
      if (err?.code === 'EADDRINUSE') return resolve(false)
      reject(err)
    })

    probe.listen(port, () => {
      probe.close(() => resolve(true))
    })
  })
}
