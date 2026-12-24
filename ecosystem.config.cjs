// Optional PM2 config for persistent VPS/Linux hosting (independent of dashboard)
module.exports = {
  apps: [
    {
      name: 'infa-qt-bot',
      script: 'apps/bot/dist/index.js',
      instances: 1,
      autorestart: true,
      watch: false,
      max_memory_restart: '768M',
      restart_delay: 5000,
      exp_backoff_restart_delay: 200,
      env: {
        NODE_ENV: 'production',
      },
    },
    {
      name: 'infa-qt-api',
      script: 'apps/api/dist/index.js',
      instances: 1,
      autorestart: true,
      watch: false,
      max_memory_restart: '512M',
      restart_delay: 3000,
      env: {
        NODE_ENV: 'production',
      },
    },
  ],
};
