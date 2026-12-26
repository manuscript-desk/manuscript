import net from 'node:net'

export function answers(port: number, host: string, timeout = 500): Promise<boolean> {
  return new Promise((resolve) => {
    const socket = net.connect({ port, host, timeout })
    socket.once('connect', () => { socket.destroy(); resolve(true) })
    socket.once('timeout', () => { socket.destroy(); resolve(false) })
    socket.once('error', () => resolve(false))
  })
}

export async function portInUse(port: number, timeout = 500): Promise<boolean> {
  return (await Promise.all(['127.0.0.1', '::1'].map((host) => answers(port, host, timeout)))).includes(true)
}
