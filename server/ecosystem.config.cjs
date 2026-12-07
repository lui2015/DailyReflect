module.exports = {
  apps: [{
    name: "dailyreflect",
    script: "index.js",
    cwd: __dirname,
    instances: 1,
    exec_mode: "fork",
    env: {
      NODE_ENV: "production",
      PORT: 3310,
      HOST: "127.0.0.1",
      TZ: "Asia/Shanghai",
      DATA_DIR: "./data",
    },
  }],
};
