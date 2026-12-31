import { useState } from 'react';
import { createRoot } from 'react-dom/client';
import { VoteCastPanel } from './components/DayVotePanels';
import { NightActionPanel } from './components/NightActionPanel';
import { TopBar } from './components/TopBar';
import './styles.css';

// Локальный просмотр компонентов через Vite, без подключения к комнате.
const params = new URLSearchParams(window.location.search);
const seats = Array.from({ length: 20 }, (_, index) => index + 1);
const nickBySeat = Object.fromEntries(seats.map((seat) => [seat, seat === 4 ? 'ДлинныйНикИгрока' : `Игрок ${seat}`]));

function Scene() {
  const [selected, setSelected] = useState<number | null>(null);
  const [accepted, setAccepted] = useState(false);
  return (
    <div className="app">
      <TopBar status="connected" />
      <main className="page">
        {params.get('scene') === 'night' ? (
          <NightActionPanel
            options={{
              phaseId: 'preview', phase: 'doctor_heal', seats,
              disabledSeats: [4], disabledReasons: { '4': 'Недоступен в эту ночь' },
              nickBySeat, canSkip: false, deadlineAt: null, selectedSeat: selected,
            }}
            selectedSeat={selected} acceptedSeat={accepted ? selected : null}
            highlight busy={false} onSelect={(seat) => { setSelected(seat); setAccepted(false); }}
            onSubmit={() => setAccepted(true)}
          />
        ) : (
          <VoteCastPanel
            roundNo={1} mySeat={1} seats={seats} nickBySeat={nickBySeat}
            deadlineAt={null} highlight busy={false} voted={accepted}
            accepted={null} progress={{ voted: 0, total: 20 }}
            onCast={() => setAccepted(true)}
          />
        )}
      </main>
    </div>
  );
}

function Gallery() {
  const scene = params.get('scene') === 'night' ? 'night' : 'vote';
  return (
    <div style={{ padding: 16 }}>
      <h1>Мобильный просмотр</h1>
      <p><a href="?scene=vote">Голосование</a> · <a href="?scene=night">Ночной выбор</a></p>
      <div style={{ display: 'flex', gap: 16, flexWrap: 'wrap', marginTop: 16 }}>
        {[320, 375, 390, 480].map((width) => (
          <section key={width}>
            <h2>{width} px</h2>
            <iframe title={`${scene}, ${width} px`} src={`?frame=1&scene=${scene}`}
              style={{ width, height: 720, border: '1px solid #555' }} />
          </section>
        ))}
      </div>
    </div>
  );
}

createRoot(document.getElementById('preview')!).render(params.has('frame') ? <Scene /> : <Gallery />);
