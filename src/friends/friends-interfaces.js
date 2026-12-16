"use strict";

// This machine's networks as Clawd Amigos sees them: the IPv4 interfaces
// another computer can reach. The service lists their addresses for a person
// to type; the search hears announcements only from their subnets. Pure: the
// table from os.networkInterfaces() is passed in.

// Interfaces nobody else can reach us on. Loopback only by its exact Unix
// names: a "lo" prefix would also drop Windows "Local Area Connection".
const VIRTUAL_IF_RE = /^(docker|br-|veth|virbr)|^lo\d*$/i;
// Wi-Fi and Ethernet, by the names macOS, Linux and Windows give them.
const LAN_IF_RE = /^(en|eth|wl|wi-?fi|ethernet)/i;
const DOCKER_BRIDGE = "172.17."; // Docker's default bridge, whatever its interface is called

// Every IPv4 entry that is not internal and not on a virtual interface.
function externalIPv4(interfaces) {
  const out = [];
  for (const [name, list] of Object.entries(interfaces || {})) {
    if (VIRTUAL_IF_RE.test(name)) continue;
    for (const item of list || []) {
      if (!item || item.internal || !(item.family === "IPv4" || item.family === 4) || !item.address) continue;
      out.push({ name, address: item.address, netmask: item.netmask });
    }
  }
  return out;
}

// [{ name, address, netmask }] in the table's order, one per reachable IPv4
// entry: the addresses a person could type, so nothing in Docker's range.
function reachableIPv4(interfaces) {
  return externalIPv4(interfaces).filter(({ address }) => !address.startsWith(DOCKER_BRIDGE));
}

// "a.b.c.d" -> an unsigned 32-bit number, or null.
function ipv4Number(text) {
  if (typeof text !== "string") return null;
  const parts = text.split(".");
  if (parts.length !== 4) return null;
  let value = 0;
  for (const part of parts) {
    if (!/^\d{1,3}$/.test(part) || Number(part) > 255) return null;
    value = value * 256 + Number(part);
  }
  return value;
}

// The subnets (address AND netmask) announcements may come from. A real LAN
// can be numbered 172.17.x too: Docker's range is left out only on an
// interface that is not Wi-Fi or Ethernet (Docker's own bridge is already
// out by its name). An entry without a readable netmask gives none.
function localSubnets(interfaces) {
  const subnets = [];
  const heard = externalIPv4(interfaces)
    .filter(({ name, address }) => LAN_IF_RE.test(name) || !address.startsWith(DOCKER_BRIDGE));
  for (const { address, netmask } of heard) {
    const ip = ipv4Number(address);
    const mask = ipv4Number(netmask);
    if (ip === null || mask === null) continue;
    subnets.push({ base: (ip & mask) >>> 0, mask });
  }
  return subnets;
}

function inSubnets(address, subnets) {
  const ip = ipv4Number(address);
  if (ip === null) return false;
  return subnets.some(({ base, mask }) => ((ip & mask) >>> 0) === base);
}

module.exports = { VIRTUAL_IF_RE, LAN_IF_RE, reachableIPv4, localSubnets, inSubnets };
