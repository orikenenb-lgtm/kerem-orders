// TEST ONLY. A cable from Sydney to Frankfurt: node slow-link.mjs <listen> <to> [round trip ms] [Mbit/s]
// Every byte arrives half a round trip later, in order, and not faster than the
// line. A real line also starts slowly after a pause; that is not simulated.
import net from "node:net";
const [listen, to, rtt = 290, mbit = 40] = process.argv.slice(2).map(Number);
const perMs = (mbit * 1e6) / 8 / 1000;
const pipe = (from, into) => {
  const line = []; // [arrives at, bytes | null = end]
  let free = 0;    // when the line has room again
  let timer = null;
  const pump = () => {
    timer = null;
    while (line.length && line[0][0] <= Date.now()) {
      const [, b] = line.shift();
      if (b) into.write(b); else into.end();
    }
    if (line.length) timer = setTimeout(pump, line[0][0] - Date.now()); else from.resume();
  };
  const put = (b) => {
    free = Math.max(free, Date.now()) + (b ? b.length / perMs : 0);
    line.push([free + rtt / 2, b]);
    if (free - Date.now() > 1000) from.pause();
    timer ??= setTimeout(pump, line[0][0] - Date.now());
  };
  from.on("data", put);
  from.on("end", () => put(null));
  from.on("error", () => into.destroy());
};
net.createServer((a) => {
  const b = net.connect(to, "127.0.0.1");
  a.setNoDelay(true); b.setNoDelay(true);
  pipe(a, b); pipe(b, a);
}).listen(listen, "127.0.0.1");
