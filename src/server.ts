import { settings } from './config'
import { connect, disconnect } from './config/database'
import { makeApp } from './app'
try {
  await connect()
  const server = makeApp().listen(settings.PORT, '127.0.0.1', () => console.log('Aurel backend ready.'))
  server.on('error', () => {
    console.error('Unable to start the API. Check if the port is already in use.')
    void disconnect().finally(() => process.exit(1))
  })
  const close = () => {
    server.close(() => void disconnect().finally(() => process.exit(0)))
    server.closeIdleConnections()
  }
  process.once('SIGINT', close)
  process.once('SIGTERM', close)
  process.once('SIGUSR2', close)
} catch (error) {
  console.error(
    'Startup failed. Check backend/.env, the database connection and storage permissions.',
    error instanceof Error ? error.name : '',
  )
  await disconnect().catch(() => {})
  process.exitCode = 1
}
