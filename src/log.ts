const recent: string[] = [];

function push(line: string) {
  recent.push(line);
  if (recent.length > 50) recent.shift();
}

export function log(msg: string) {
  const line = `${new Date().toISOString()} ${msg}`;
  console.log(line);
  push(line);
}

export function warn(msg: string) {
  const line = `${new Date().toISOString()} WARN ${msg}`;
  console.warn(line);
  push(line);
}

export function errorLog(label: string, e: unknown) {
  const msg = e instanceof Error ? e.message : String(e);
  const line = `${new Date().toISOString()} ERROR ${label}: ${msg.slice(0, 300)}`;
  console.error(line);
  push(line);
}

export function recentLogs() {
  return recent.slice(-30);
}
