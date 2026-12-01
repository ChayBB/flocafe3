const net = require('node:net');
const fs = require('node:fs');
const { createHash } = require('node:crypto');

if (process.env.FLO_QA_MODE !== '1' || process.getuid() !== 10001) throw new Error('QA container required');
net.createServer((socket) => {
  const hash = createHash('sha256');
  let bytes = 0;
  socket.setTimeout(10000, () => socket.destroy());
  socket.on('error', () => {});
  socket.on('data', (chunk) => {
    bytes += chunk.length;
    if (bytes > 1024 * 1024) return socket.destroy();
    hash.update(chunk);
    if (chunk.length === 3 && chunk[0] === 0x10 && chunk[1] === 0x04) {
      socket.write(Buffer.from([0x12]));
    }
  });
  socket.on('end', () => {
    fs.appendFileSync('/qa/logs/print-capture.jsonl', JSON.stringify({ bytes, sha256: hash.digest('hex') }) + '\n');
    socket.end();
  });
}).listen(19100, '0.0.0.0', () => console.log('QA mock printer ready'));
