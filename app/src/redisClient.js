// Web build of ARDM's redisClient.js. Same exported API, but the ioredis clients (and any
// SSH tunnels / TLS material) live in the Node server; see server/redisFactory.mjs and
// src/web/remoteRedis.js.
import vue from '@/main.js';
import { connect, setCommandLogger } from '@/web/remoteRedis.js';

setCommandLogger((record) => {
  vue.$bus.$emit('commandLog', record);
});

function watchRetry(client) {
  // server-side retryStrategy gave up (ARDM showed this message from retryStragety)
  client.on('kvguiRetryExhausted', () => {
    vue.$message.error('Too Many Attempts To Reconnect. Please Check The Server Status!');
    vue.$bus.$emit('closeConnection');
  });
  return client;
}

export default {
  createConnection(host, port, auth, config) {
    return connect({ host, port, auth, config: JSON.parse(JSON.stringify(config)) }).then(watchRetry);
  },

  createSSHConnection(sshOptions, host, port, auth, config) {
    const configRaw = JSON.parse(JSON.stringify(config));
    return connect({
      host, port, auth, config: configRaw, sshOptions: JSON.parse(JSON.stringify(sshOptions)),
    }).then(watchRetry);
  },

  getSSHAuthType(options = {}) {
    if (options.authType) {
      return options.authType;
    }
    // Compatible with old config: privatekey > password > agent
    if (options.privatekey) {
      return 'privatekey';
    }
    if (options.password) {
      return 'password';
    }
    if (options.agentPath) {
      return 'agent';
    }
    return 'privatekey';
  },
};
