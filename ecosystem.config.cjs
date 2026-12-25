module.exports = {
  apps: [
    {
      name: 'ipo-tele',
      script: 'dist/src/server.js',
      instances: 1,
      exec_mode: 'fork',
      autorestart: true,
      max_memory_restart: '512M',
      env: {
        NODE_ENV: 'production',
        BOT_MODE: 'polling',
        PORT: 3180,
        CRON_INTERVAL_MINUTES: 15,
      },
    },
  ],
};
