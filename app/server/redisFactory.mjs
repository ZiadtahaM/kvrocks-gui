// Server-side port of ARDM's src/redisClient.js: builds ioredis clients (standalone,
// cluster, sentinel, SSH tunnels, TLS). The browser never holds sockets; it drives these
// clients through server/index.mjs.
import fs from 'node:fs';
import Redis from 'ioredis';
import { createTunnel } from 'tunnel-ssh';

const ALLOW_SERVER_FILES = process.env.KVGUI_ALLOW_SERVER_FILES === '1';

// ARDM's reply transformer: keep HGETALL as [[field, value], ...] so binary fields survive.
Redis.Command.setReplyTransformer('hgetall', (result) => {
  const arr = [];
  for (let i = 0; i < result.length; i += 2) arr.push([result[i], result[i + 1]]);
  return arr;
});

/**
 * File fields (TLS ca/cert/key, SSH private key) arrive either as an upload made in the
 * browser ("upload:<name>:<base64>") or, when KVGUI_ALLOW_SERVER_FILES=1, as a path on
 * the machine that runs this server.
 */
export function getFileContent(file) {
  if (!file) return undefined;
  if (file.startsWith('upload:')) {
    const b64 = file.slice(file.indexOf(':', 7) + 1);
    return Buffer.from(b64, 'base64');
  }
  if (!ALLOW_SERVER_FILES) {
    throw new Error(`Reading "${file}" from the server is disabled; upload the file instead (or set KVGUI_ALLOW_SERVER_FILES=1).`);
  }
  return fs.readFileSync(file);
}

export function createFactory({ onRetryExhausted }) {
  const factory = {
    createConnection(host, port, auth, config, forceStandalone = false, removeDb = false) {
      const options = factory.getRedisOptions(host, port, auth, config);
      if (removeDb) delete options.db;

      if (forceStandalone) return new Redis(options);
      if (config.sentinelOptions) return new Redis(factory.getSentinelOptions(host, port, auth, config));
      if (config.cluster) {
        return new Redis.Cluster([{ port, host }], factory.getClusterOptions(options, config.natMap || {}));
      }
      return new Redis(options);
    },

    createSSHConnection(sshOptions, host, port, auth, config) {
      let sshOptionsDict;
      try {
        sshOptionsDict = factory.getSSHOptions(sshOptions, host, port);
      } catch (e) {
        return Promise.reject(e);
      }
      const configRaw = JSON.parse(JSON.stringify(config));
      const tunnels = [];

      return new Promise((resolve, reject) => {
        createTunnel(...Object.values(sshOptionsDict)).then(([server]) => {
          tunnels.push(server);
          const listen = server.address();

          if (configRaw.sentinelOptions) {
            const client = factory.createConnection(listen.address, listen.port, auth, configRaw, true, true);
            client.on('ready', () => {
              client.call('sentinel', 'get-master-addr-by-name', configRaw.sentinelOptions.masterName).then((reply) => {
                if (!reply) return reject(new Error(`Master name "${configRaw.sentinelOptions.masterName}" not exists!`));
                return factory.createClusterSSHTunnels(sshOptionsDict, [{ host: reply[0], port: reply[1] }]).then((lines) => {
                  client.disconnect();
                  const c = factory.createConnection(lines[0].localHost, lines[0].localPort,
                    configRaw.sentinelOptions.nodePassword, configRaw, true);
                  c.sshTunnels = tunnels.concat(lines.map(l => l.server));
                  resolve(c);
                });
              }).catch(reject);
            });
            client.on('error', reject);
          } else if (configRaw.cluster) {
            const client = factory.createConnection(listen.address, listen.port, auth, configRaw, true);
            client.on('ready', () => {
              client.call('cluster', 'nodes').then((reply) => {
                const nodes = factory.getClusterNodes(reply);
                return factory.createClusterSSHTunnels(sshOptionsDict, nodes).then((lines) => {
                  client.disconnect();
                  configRaw.natMap = factory.initNatMap(lines);
                  const c = factory.createConnection(lines[0].localHost, lines[0].localPort, auth, configRaw);
                  c.sshTunnels = tunnels.concat(lines.map(l => l.server));
                  resolve(c);
                });
              }).catch(reject);
            });
            client.on('error', reject);
          } else {
            const c = factory.createConnection(listen.address, listen.port, auth, configRaw);
            c.sshTunnels = tunnels;
            resolve(c);
          }
        }).catch(reject);
      });
    },

    getSSHAuthType(options = {}) {
      if (options.authType) return options.authType;
      if (options.privatekey) return 'privatekey';
      if (options.password) return 'password';
      if (options.agentPath) return 'agent';
      return 'privatekey';
    },

    getSSHAgentPath(options) {
      if (options.agentPath) return options.agentPath;
      if (process.env.SSH_AUTH_SOCK) return process.env.SSH_AUTH_SOCK;
      if (process.platform === 'win32') return 'pageant';
      return undefined;
    },

    getSSHOptions(options, host, port) {
      const tunnelOptions = { autoClose: false };
      const serverOptions = { host: '127.0.0.1', port: 0 };
      const sshOptions = {
        host: options.host,
        port: options.port,
        username: options.username,
        readyTimeout: options.timeout > 0 ? options.timeout * 1000 : 30000,
        keepaliveInterval: 10000,
      };
      const authType = factory.getSSHAuthType(options);
      if (authType === 'privatekey') {
        sshOptions.privateKey = getFileContent(options.privatekey);
        sshOptions.passphrase = options.passphrase || undefined;
      } else if (authType === 'agent') {
        const agent = factory.getSSHAgentPath(options);
        if (!agent) throw new Error('Please configure agent path or set env SSH_AUTH_SOCK');
        sshOptions.agent = agent;
      } else {
        sshOptions.password = options.password;
      }
      const forwardOptions = { dstAddr: host, dstPort: port };
      return { tunnelOptions, serverOptions, sshOptions, forwardOptions };
    },

    getRedisOptions(host, port, auth, config) {
      return {
        host,
        port,
        family: 0,
        connectTimeout: 30000,
        retryStrategy: times => factory.retryStrategy(times),
        enableReadyCheck: false,
        connectionName: config.connectionName || null,
        password: auth,
        db: config.db ? config.db : undefined,
        username: config.username || undefined,
        tls: config.sslOptions ? factory.getTLSOptions(config.sslOptions) : undefined,
        connectionReadOnly: config.connectionReadOnly ? true : undefined,
        stringNumbers: true,
      };
    },

    getSentinelOptions(host, port, auth, config) {
      return {
        sentinels: [{ host, port }],
        sentinelPassword: auth,
        password: config.sentinelOptions.nodePassword,
        name: config.sentinelOptions.masterName,
        connectTimeout: 30000,
        retryStrategy: times => factory.retryStrategy(times),
        enableReadyCheck: false,
        connectionName: config.connectionName || null,
        db: config.db ? config.db : undefined,
        username: config.username || undefined,
        tls: config.sslOptions ? factory.getTLSOptions(config.sslOptions) : undefined,
        connectionReadOnly: config.connectionReadOnly ? true : undefined,
        stringNumbers: true,
      };
    },

    getClusterOptions(redisOptions, natMap = {}) {
      return {
        connectionName: redisOptions.connectionName,
        enableReadyCheck: false,
        slotsRefreshTimeout: 30000,
        redisOptions,
        natMap,
        connectionReadOnly: redisOptions.connectionReadOnly,
      };
    },

    getClusterNodes(nodes, type = 'master') {
      const result = [];
      for (let node of String(nodes).split('\n')) {
        if (!node) continue;
        node = node.trim().split(' ');
        if (node[2].includes(type)) {
          const dsn = node[1].split('@')[0];
          const i = dsn.lastIndexOf(':');
          result.push({ host: dsn.substr(0, i), port: dsn.substr(i + 1) });
        }
      }
      return result;
    },

    createClusterSSHTunnels(sshConfig, nodes) {
      return Promise.all(nodes.map((node) => {
        const copy = {
          tunnelOptions: { ...sshConfig.tunnelOptions },
          serverOptions: { ...sshConfig.serverOptions },
          sshOptions: { ...sshConfig.sshOptions },
          forwardOptions: { ...sshConfig.forwardOptions, dstAddr: node.host, dstPort: Number(node.port) },
        };
        return createTunnel(...Object.values(copy)).then(([server]) => {
          const addr = server.address();
          return { server, localHost: addr.address, localPort: addr.port, dstHost: node.host, dstPort: node.port };
        });
      }));
    },

    initNatMap(lines) {
      const natMap = {};
      for (const l of lines) natMap[`${l.dstHost}:${l.dstPort}`] = { host: l.localHost, port: l.localPort };
      return natMap;
    },

    getTLSOptions(options) {
      const ca = getFileContent(options.ca);
      // Upstream ARDM never verifies. Here: with a CA supplied the chain is verified
      // (hostname too when an SNI servername is set); without one we keep ARDM's
      // permissive behaviour so self-signed kvrocks setups still connect.
      const tls = {
        ca,
        key: getFileContent(options.key),
        cert: getFileContent(options.cert),
        servername: options.servername || undefined,
        rejectUnauthorized: Boolean(ca),
      };
      if (!options.servername) tls.checkServerIdentity = () => undefined;
      return tls;
    },

    retryStrategy(times) {
      if (times >= 3) {
        onRetryExhausted();
        return false;
      }
      return Math.min(times * 200, 1000);
    },
  };
  return factory;
}
