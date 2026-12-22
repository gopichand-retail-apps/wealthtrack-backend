import { isIPv6 } from 'node:net';

const defaultAllowedHosts = ['127.0.0.1', 'localhost', '[::1]'];
const hostnamePattern = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/i;
const authorityPattern = /^(\[[0-9a-f:.]+\]|[a-z0-9.-]+)(?::([0-9]{1,5}))?$/i;

function validHostname(hostname) {
  if (hostname.startsWith('[') && hostname.endsWith(']')) {
    return isIPv6(hostname.slice(1, -1));
  }
  return (
    hostname.length <= 253 &&
    hostname.split('.').every((label) => hostnamePattern.test(label))
  );
}

export function resolveAllowedHosts(
  setting = process.env.WEALTHTRACK_ALLOWED_HOSTS,
) {
  if (setting === undefined) return new Set(defaultAllowedHosts);
  const configured = setting
    .split(',')
    .map((hostname) => hostname.trim().toLowerCase());
  if (configured.some((hostname) => !validHostname(hostname))) {
    throw new Error(
      'Invalid WEALTHTRACK_ALLOWED_HOSTS: provide comma-separated hostnames without wildcards or ports.',
    );
  }
  return new Set([...defaultAllowedHosts, ...configured]);
}

export function createHostValidator(
  setting = process.env.WEALTHTRACK_ALLOWED_HOSTS,
) {
  const allowedHosts = resolveAllowedHosts(setting);
  return function isHostAllowed(request) {
    const hosts = request.headersDistinct.host;
    if (!hosts || hosts.length !== 1) return false;
    const authority = authorityPattern.exec(hosts[0]);
    if (!authority) return false;
    const [, hostname, portText] = authority;
    if (!allowedHosts.has(hostname.toLowerCase())) return false;
    if (portText === undefined) return true;
    const port = Number(portText);
    return port >= 1 && port <= 65535;
  };
}
