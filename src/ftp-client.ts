import { Client } from "basic-ftp";
import { Writable } from "stream";

export interface RemoteFile {
  name: string;
  size: number;
  date: string;
  isDirectory: boolean;
}

async function withFtpClient<T>(
  host: string,
  accessCode: string,
  fn: (client: Client) => Promise<T>,
): Promise<T> {
  const client = new Client(60_000);
  client.ftp.verbose = false;
  try {
    await client.access({
      host,
      port: 990,
      user: "bblp",
      password: accessCode,
      secure: "implicit",
      secureOptions: { rejectUnauthorized: false },
    });
    return await fn(client);
  } finally {
    client.close();
  }
}

async function listFiles(
  host: string,
  accessCode: string,
): Promise<RemoteFile[]> {
  return withFtpClient(host, accessCode, async (client) => {
    const list = await client.list("/");
    return list.map((f) => ({
      name: f.name,
      size: f.size,
      date: f.modifiedAt?.toISOString() || f.rawModifiedAt || "",
      isDirectory: f.isDirectory,
    }));
  });
}

async function uploadFile(
  host: string,
  accessCode: string,
  localPath: string,
  remoteName: string,
): Promise<void> {
  return withFtpClient(host, accessCode, async (client) => {
    await client.uploadFrom(localPath, `/${remoteName}`);
  });
}

async function readRemoteFile(
  host: string,
  accessCode: string,
  remoteName: string,
): Promise<Buffer> {
  const chunks: Buffer[] = [];
  const sink = new Writable({
    write(chunk: Buffer, _encoding, done) {
      chunks.push(chunk);
      done();
    },
  });
  await withFtpClient(host, accessCode, async (client) => {
    await client.downloadTo(sink, `/${remoteName}`);
  });
  return Buffer.concat(chunks);
}

/** File access for one printer. An interface so tools can be tested without a printer. */
export interface PrinterFiles {
  list(): Promise<RemoteFile[]>;
  read(name: string): Promise<Buffer>;
  upload(localPath: string, name: string): Promise<void>;
}

export function printerFiles(host: string, accessCode: string): PrinterFiles {
  return {
    list: () => listFiles(host, accessCode),
    read: (name) => readRemoteFile(host, accessCode, name),
    upload: (localPath, name) => uploadFile(host, accessCode, localPath, name),
  };
}
