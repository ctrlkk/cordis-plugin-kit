module.exports = {
  apps: [
    {
      name: "cordis-plugin-kit",
      cwd: __dirname,
      script: process.execPath,
      interpreter: "none",
      args: [
        "--env-file-if-exists=.env",
        "--use-env-proxy",
        "--enable-source-maps",
        "apps/cordis-server/dist/server.js",
        "--web-dir",
        "apps/cordis-web/dist",
      ],
      instances: 1,
      exec_mode: "fork",
    },
  ],
};
