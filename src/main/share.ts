import path from "node:path";
import type { ShareState } from "../shared/types";
import { UserError } from "./errors";
import { PreviewServer } from "./preview";
import { addresses } from "./remote";
import { Workspace } from "./workspace";

/** One website of the user, open to the devices in the same network until it is stopped or Umbra quits. */
export class Share {
  private server: PreviewServer | null = null;
  state: ShareState | null = null;
  constructor(private changed: (state: ShareState | null) => void, private home: () => string[] = () => addresses().home, private port = 8080) {}

  /** `page`: the file that is the start page, inside `root`. Only its folder is shared. */
  async start(root: string, page: string): Promise<ShareState> {
    // 169.254.x.x is what a computer gives itself when there is no network.
    const [ip] = this.home().filter((a) => !a.startsWith("169.254."));
    if (!ip) throw new UserError("This computer is not connected to a Wi-Fi or other network now, so no other device can reach it. The user has to connect it to the Wi-Fi first.");
    const folder = path.join(root, path.dirname(page)), server = new PreviewServer(new Workspace(folder), true);
    this.stop();
    const port = await server.listen(this.port, "0.0.0.0").catch(() => server.listen(0, "0.0.0.0"));
    this.server = server;
    const file = path.basename(page);
    this.state = { url: `http://${ip}:${port}/${/^index\.html$/i.test(file) ? "" : encodeURIComponent(file)}`, name: path.basename(folder) };
    this.changed(this.state);
    return this.state;
  }
  stop(): boolean {
    if (!this.server) return false;
    this.server.stop(); this.server = null; this.state = null;
    this.changed(null);
    return true;
  }
}
