export interface ServiceDef {
  name: string;
  port: number;
  host?: string;         // default 0.0.0.0 / 127.0.0.1
  healthPath?: string;   // path waitForHttp checks, default '/'
  description?: string;
}
