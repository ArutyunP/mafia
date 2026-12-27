import { describe, expect, it } from 'vitest';
import { detectLanAddress } from '../src/network.js';

type Interfaces = ReturnType<typeof import('node:os').networkInterfaces>;

function iface(address: string, internal = false) {
  return {
    address,
    netmask: '255.255.255.0',
    family: 'IPv4' as const,
    mac: '00:00:00:00:00:00',
    internal,
    cidr: `${address}/24`,
  };
}

describe('detectLanAddress: адрес для QR-кода комнаты', () => {
  it('выбирает адрес Wi-Fi в домашней сети и игнорирует loopback', () => {
    const interfaces = {
      'Беспроводная сеть': [iface('192.168.0.114')],
      'Loopback Pseudo-Interface 1': [iface('127.0.0.1', true)],
    } as unknown as Interfaces;

    expect(detectLanAddress(interfaces)).toBe('192.168.0.114');
  });

  it('предпочитает физический адаптер виртуальному (WSL, Hyper-V, VPN)', () => {
    const interfaces = {
      'vEthernet (WSL)': [iface('172.24.16.1')],
      'Radmin VPN': [iface('26.12.34.56')],
      'Ethernet': [iface('10.0.0.15')],
      'Wi-Fi': [iface('192.168.1.42')],
    } as unknown as Interfaces;

    expect(detectLanAddress(interfaces)).toBe('192.168.1.42');
  });

  it('пропускает link-local 169.254.* и возвращает null без подходящего интерфейса', () => {
    const linkLocal = {
      Ethernet: [iface('169.254.10.20')],
      'Loopback Pseudo-Interface 1': [iface('127.0.0.1', true)],
    } as unknown as Interfaces;
    expect(detectLanAddress(linkLocal)).toBeNull();
    expect(detectLanAddress({} as unknown as Interfaces)).toBeNull();
  });
});
