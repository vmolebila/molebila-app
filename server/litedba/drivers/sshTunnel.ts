import net from 'node:net';
import { Client as SshClient, type ConnectConfig } from 'ssh2';
import type { SshConfig } from '../../../shared/litedba.js';
import type { ConnectionSecrets } from '../storage/vault.js';

export interface ActiveTunnel {
  localHost: string;
  localPort: number;
  close: () => Promise<void>;
}

export async function openSshTunnel(
  ssh: SshConfig,
  secrets: ConnectionSecrets,
  targetHost: string,
  targetPort: number,
): Promise<ActiveTunnel> {
  const client = new SshClient();
  const cfg: ConnectConfig = {
    host: ssh.host,
    port: ssh.port || 22,
    username: ssh.username,
    readyTimeout: 10_000,
  };
  if (ssh.authMethod === 'privateKey' && secrets.sshPrivateKey) {
    cfg.privateKey = secrets.sshPrivateKey;
    if (secrets.sshPassphrase) cfg.passphrase = secrets.sshPassphrase;
  } else if (secrets.sshPassword) {
    cfg.password = secrets.sshPassword;
  }

  await new Promise<void>((resolve, reject) => {
    client.once('ready', () => resolve());
    client.once('error', (err) => reject(err));
    client.connect(cfg);
  });

  const server = net.createServer((socket) => {
    client.forwardOut('127.0.0.1', socket.remotePort || 0, targetHost, targetPort, (err, stream) => {
      if (err) {
        socket.destroy(err);
        return;
      }
      socket.pipe(stream).pipe(socket);
      socket.on('error', () => stream.end());
      stream.on('error', () => socket.end());
    });
  });

  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => resolve());
  });

  const addr = server.address() as net.AddressInfo;
  return {
    localHost: '127.0.0.1',
    localPort: addr.port,
    close: async () => {
      await new Promise<void>((res) => server.close(() => res()));
      client.end();
    },
  };
}
