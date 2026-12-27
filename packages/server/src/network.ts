import { networkInterfaces } from 'node:os';

/** Типичные виртуальные/служебные адаптеры, чей адрес недоступен телефонам в LAN. */
const VIRTUAL_ADAPTER =
  /(vethernet|hyper-v|wsl|vmware|virtualbox|vbox|docker|loopback|bluetooth|tailscale|zerotier|radmin|hamachi|wireguard|openvpn|vpn|tun\d|tap\d|utun|wintun)/i;

function isPrivateIpv4(address: string): boolean {
  const parts = address.split('.').map(Number);
  if (parts.length !== 4 || parts.some((part) => !Number.isInteger(part))) {
    return false;
  }
  const [a, b] = parts as [number, number, number, number];
  return a === 10 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168);
}

/** Вес адреса: меньше — предпочтительнее. Домашние сети 192.168.* важнее прочих. */
function addressRank(name: string, address: string): number {
  const virtual = VIRTUAL_ADAPTER.test(name);
  const kind = address.startsWith('192.168.')
    ? 0
    : address.startsWith('10.')
      ? 1
      : isPrivateIpv4(address)
        ? 2
        : 3;
  return (virtual ? 10 : 0) + kind;
}

/**
 * IPv4-адрес машины в локальной сети для ссылки и QR-кода (например, `192.168.0.114`).
 * Возвращает `null`, если подходящего внешнего интерфейса нет.
 */
export function detectLanAddress(
  interfaces: ReturnType<typeof networkInterfaces> = networkInterfaces(),
): string | null {
  const candidates: Array<{ address: string; rank: number; name: string }> = [];
  for (const [name, list] of Object.entries(interfaces)) {
    for (const info of list ?? []) {
      if (info.family !== 'IPv4' || info.internal) {
        continue;
      }
      // 169.254.* — link-local, по нему телефон обычно не достучится.
      if (info.address.startsWith('169.254.')) {
        continue;
      }
      candidates.push({ address: info.address, rank: addressRank(name, info.address), name });
    }
  }
  candidates.sort(
    (left, right) =>
      left.rank - right.rank ||
      left.name.localeCompare(right.name) ||
      left.address.localeCompare(right.address),
  );
  return candidates[0]?.address ?? null;
}
