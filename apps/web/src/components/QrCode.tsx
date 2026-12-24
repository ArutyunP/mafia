import { useEffect, useState } from 'react';

/** QR ссылки на комнату генерируется локально, без внешних сервисов. */
export function QrCode({ value, size = 220 }: { value: string; size?: number }) {
  const [src, setSrc] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    setSrc(null);
    void import('qrcode')
      .then(async (module) => {
        const dataUrl = await module.toDataURL(value, {
          errorCorrectionLevel: 'M',
          margin: 1,
          width: size,
          color: { dark: '#111114', light: '#ffffff' },
        });
        if (!cancelled) {
          setSrc(dataUrl);
        }
      })
      .catch(() => {
        if (!cancelled) {
          setSrc(null);
        }
      });
    return () => {
      cancelled = true;
    };
  }, [value, size]);

  if (!src) {
    return (
      <div className="qr-placeholder" style={{ width: size, height: size }} aria-hidden="true">
        QR
      </div>
    );
  }

  return (
    <img
      className="qr"
      src={src}
      width={size}
      height={size}
      alt="QR-код со ссылкой на комнату"
    />
  );
}
