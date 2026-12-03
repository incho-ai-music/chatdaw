const { lookup } = require("node:dns");
const { get } = require("node:https");
const { BlockList, isIP } = require("node:net");

const blocked = new BlockList();
for (const [network, bits] of [
  ["0.0.0.0", 8], ["10.0.0.0", 8], ["100.64.0.0", 10], ["127.0.0.0", 8],
  ["169.254.0.0", 16], ["172.16.0.0", 12], ["192.0.0.0", 24], ["192.0.2.0", 24],
  ["192.88.99.0", 24], ["192.168.0.0", 16], ["198.18.0.0", 15], ["198.51.100.0", 24],
  ["203.0.113.0", 24], ["224.0.0.0", 3],
]) blocked.addSubnet(network, bits);
const limit = 40 * 1024 * 1024;

function publicLookup(host, _options, callback) {
  lookup(host, { family: 4 }, (error, address) => {
    if (error || blocked.check(address)) return callback(error || new Error("non-public address"));
    callback(null, address, 4);
  });
}

function httpsAudioUrl(value) {
  const url = new URL(value);
  if (url.protocol !== "https:" || url.port || url.username || url.password || isIP(url.hostname.replace(/^\[|\]$/g, ""))) {
    throw new Error("invalid audio address");
  }
  return url;
}

async function downloadAudio(value, redirects = 0, signal = AbortSignal.timeout(90000)) {
  const url = httpsAudioUrl(value);
  return new Promise((resolve, reject) => {
    // DNS is checked in the socket's lookup, so the connection uses the checked address.
    const request = get(url, { signal, lookup: publicLookup, family: 4, agent: false }, async response => {
      try {
        if ([301, 302, 303, 307, 308].includes(response.statusCode) && redirects < 3 && response.headers.location) {
          response.destroy();
          return resolve(await downloadAudio(new URL(response.headers.location, url), redirects + 1, signal));
        }
        if (response.statusCode !== 200 || Number(response.headers["content-length"]) > limit) throw new Error("unavailable audio");
        const chunks = [];
        let size = 0;
        for await (const chunk of response) {
          size += chunk.length;
          if (size > limit) throw new Error("audio too large");
          chunks.push(chunk);
        }
        const body = Buffer.concat(chunks);
        if (body.length < 4 || (body.toString("ascii", 0, 3) !== "ID3" && !(body[0] === 0xff && (body[1] & 0xe0) === 0xe0))) throw new Error("invalid MP3");
        resolve(body);
      } catch (error) {
        response.destroy();
        reject(error);
      }
    });
    request.on("error", reject);
  });
}

module.exports = { downloadAudio, httpsAudioUrl };
