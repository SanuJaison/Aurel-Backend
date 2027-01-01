import { settings } from './config'
import { connect, disconnect } from './config/database'
import { makeApp } from './app'
try {
  await connect()
  const server = makeApp().listen(settings.PORT, settings.host, () => {
    console.log('Aurel backend ready on port ' + settings.PORT)
    if (settings.MEDIA_STORAGE === 'local' && !settings.localStorageReady)
      console.warn('Uploads are disabled. Configure Cloudinary or mount a persistent disk and set STORAGE_DIR.')
    if (settings.production && !settings.WEB_ORIGIN)
      console.warn('Set WEB_ORIGIN to allow requests from your frontend.')
  })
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
    'Startup failed. Check the environment variables, database connection and storage permissions.',
    error instanceof Error ? error.name : '',
  )
  await disconnect().catch(() => {})
  process.exitCode = 1
}
