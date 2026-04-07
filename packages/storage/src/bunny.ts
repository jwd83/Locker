import type { StorageProvider } from "./interface";
import { createLocalFileSignature } from "./local-signing";

export interface BunnyStorageConfig {
  apiKey: string;
  storageZoneName: string;
  /** Storage API hostname, e.g. "storage.bunnycdn.com" or "ny.storage.bunnycdn.com" */
  hostname?: string;
}

const REGION_HOSTNAMES: Record<string, string> = {
  de: "storage.bunnycdn.com",
  ny: "ny.storage.bunnycdn.com",
  la: "la.storage.bunnycdn.com",
  sg: "sg.storage.bunnycdn.com",
  syd: "syd.storage.bunnycdn.com",
  uk: "uk.storage.bunnycdn.com",
  se: "se.storage.bunnycdn.com",
  br: "br.storage.bunnycdn.com",
  jh: "jh.storage.bunnycdn.com",
};

function resolveHostname(hostnameOrRegion?: string): string {
  if (!hostnameOrRegion) return "storage.bunnycdn.com";
  if (hostnameOrRegion.includes(".")) return hostnameOrRegion;
  return REGION_HOSTNAMES[hostnameOrRegion] ?? "storage.bunnycdn.com";
}

export class BunnyStorageAdapter implements StorageProvider {
  readonly supportsPresignedUpload = false;

  private apiKey: string;
  private storageZoneName: string;
  private hostname: string;

  constructor(config?: BunnyStorageConfig) {
    this.apiKey = config?.apiKey ?? process.env.BUNNY_API_KEY!;
    this.storageZoneName =
      config?.storageZoneName ?? process.env.BUNNY_STORAGE_ZONE!;
    this.hostname = resolveHostname(
      config?.hostname ?? process.env.BUNNY_REGION,
    );
  }

  private url(path: string): string {
    return `https://${this.hostname}/${this.storageZoneName}/${path}`;
  }

  async upload(params: {
    path: string;
    data: Buffer | ReadableStream;
    contentType: string;
    metadata?: Record<string, string>;
  }): Promise<{ url: string; path: string }> {
    let body: Buffer | ReadableStream = params.data;
    if (!Buffer.isBuffer(body)) {
      const reader = (body as ReadableStream).getReader();
      const chunks: Uint8Array[] = [];
      let done = false;
      while (!done) {
        const result = await reader.read();
        done = result.done;
        if (result.value) chunks.push(result.value);
      }
      body = Buffer.concat(chunks);
    }

    const response = await fetch(this.url(params.path), {
      method: "PUT",
      headers: {
        AccessKey: this.apiKey,
        "Content-Type": "application/octet-stream",
      },
      body: new Uint8Array(body),
    });

    if (!response.ok) {
      throw new Error(
        `Bunny upload failed (${response.status}): ${await response.text()}`,
      );
    }

    const url = await this.getSignedUrl(params.path);
    return { url, path: params.path };
  }

  async download(path: string): Promise<{
    data: ReadableStream;
    contentType: string;
    size: number;
  }> {
    const response = await fetch(this.url(path), {
      headers: { AccessKey: this.apiKey },
    });

    if (!response.ok || !response.body) {
      throw new Error(
        `Bunny download failed (${response.status}): ${path}`,
      );
    }

    return {
      data: response.body,
      contentType:
        response.headers.get("content-type") ?? "application/octet-stream",
      size: Number(response.headers.get("content-length") ?? 0),
    };
  }

  async getSignedUrl(path: string, expiresIn = 3600): Promise<string> {
    // Route downloads through the app server, same pattern as local storage.
    const ttl = Math.max(1, Math.floor(expiresIn));
    const expiresAt = Math.floor(Date.now() / 1000) + ttl;
    const signature = createLocalFileSignature(path, expiresAt);
    const encodedPath = path
      .split("/")
      .map(encodeURIComponent)
      .join("/");
    return `/api/files/serve/${encodedPath}?exp=${expiresAt}&sig=${signature}`;
  }

  async getUploadUrl(params: {
    path: string;
    contentType: string;
    expiresIn?: number;
  }): Promise<{ url: string }> {
    return { url: `/api/upload?path=${encodeURIComponent(params.path)}` };
  }

  async delete(path: string): Promise<void> {
    const response = await fetch(this.url(path), {
      method: "DELETE",
      headers: { AccessKey: this.apiKey },
    });

    // 404 is fine — the file is already gone
    if (!response.ok && response.status !== 404) {
      throw new Error(
        `Bunny delete failed (${response.status}): ${await response.text()}`,
      );
    }
  }

  async exists(path: string): Promise<boolean> {
    const response = await fetch(this.url(path), {
      method: "HEAD",
      headers: { AccessKey: this.apiKey },
    });
    return response.ok;
  }
}
