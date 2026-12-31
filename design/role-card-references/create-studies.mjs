import { writeFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';

const base = (figure, title) => `<svg xmlns="http://www.w3.org/2000/svg" width="360" height="500" viewBox="0 0 360 500">
<defs>
 <radialGradient id="paper"><stop stop-color="#fff0c9"/><stop offset=".72" stop-color="#e5cfa1"/><stop offset="1" stop-color="#ad9068"/></radialGradient>
 <linearGradient id="skin" x1="0" y1="0" x2=".9" y2=".7"><stop stop-color="#f1c69a"/><stop offset=".47" stop-color="#d89b72"/><stop offset="1" stop-color="#98634d"/></linearGradient>
 <linearGradient id="coat" x2=".8" y2="1"><stop stop-color="#87917d"/><stop offset=".5" stop-color="#526554"/><stop offset="1" stop-color="#293b35"/></linearGradient>
 <linearGradient id="white" x2=".8" y2="1"><stop stop-color="#f2dfb8"/><stop offset=".5" stop-color="#d3c39e"/><stop offset="1" stop-color="#8d927d"/></linearGradient>
 <linearGradient id="hat" x2=".8" y2="1"><stop stop-color="#ab7650"/><stop offset=".5" stop-color="#81533c"/><stop offset="1" stop-color="#503b32"/></linearGradient>
 <filter id="grain"><feTurbulence type="fractalNoise" baseFrequency=".65" numOctaves="3" stitchTiles="stitch"/></filter>
 <pattern id="lines" width="5" height="5" patternUnits="userSpaceOnUse"><path d="M0 5 5 0" stroke="#302e27" stroke-opacity=".25" stroke-width=".7"/></pattern>
 <clipPath id="art"><rect x="20" y="20" width="320" height="422" rx="140"/></clipPath>
</defs>
<rect x="1" y="1" width="358" height="498" rx="20" fill="#43594f" stroke="#283b33" stroke-width="2"/>
<rect x="9" y="9" width="342" height="482" rx="15" fill="url(#paper)" stroke="#ad9b74" stroke-width="2"/>
<g clip-path="url(#art)">
 <rect x="20" y="20" width="320" height="422" fill="url(#paper)"/>
 <ellipse cx="180" cy="249" rx="132" ry="175" fill="#b18e64" opacity=".16"/>
 ${figure}
</g>
<rect x="20" y="20" width="320" height="422" rx="140" fill="none" stroke="#9c815b" stroke-width="2"/>
<path d="M12 445h336v43H12z" fill="#43594f"/>
<text x="180" y="474" text-anchor="middle" fill="#f6e4be" font-family="Georgia,serif" font-weight="bold" font-size="23" letter-spacing="3">${title}</text>
<rect x="3" y="3" width="354" height="494" rx="18" filter="url(#grain)" opacity=".09" pointer-events="none"/>
</svg>`;

const sheriff = `
<!-- Пальто и воротник -->
<path d="M25 445q5-84 54-112l63-29 66-5 62 31q51 25 65 115z" fill="url(#coat)" stroke="#344438" stroke-width="3"/>
<path d="m137 300 41 49 35-49 23 35-54 97-63-97z" fill="#d8bb87"/>
<path d="m171 342 12 4 9-6-4 23 10 50-18 24-12-30 9-45z" fill="#855542"/>
<path d="m133 302-52 31 23 49 28-13-8 25 56 46-30-106zM212 302l53 31-22 47-28-12 9 25-44 47 28-107z" fill="#64735d" stroke="#394b3d" stroke-width="3"/>
<path d="M43 409q20-46 42-56l21 40-25 53H25zM261 355q48 25 73 90h-65l-26-51z" fill="url(#lines)"/>
<path d="m236 345 6 9 12 1-9 8 3 12-12-6-10 6 2-12-9-8 12-1z" fill="#c5a45b" stroke="#71562f" stroke-width="2"/>
<!-- Лицо -->
<path d="m140 252-7 56 43 35 36-40-10-56z" fill="url(#skin)" stroke="#875c45" stroke-width="2"/>
<path d="M108 158q-19 1-16 24 4 22 23 24m113-46q19-6 20 15 0 22-21 30" fill="#b77d5d" stroke="#89573f" stroke-width="3"/>
<path d="M108 141q9-43 70-44 56 3 58 58l-10 70q-4 37-43 69-23 13-48-14-20-23-24-56z" fill="url(#skin)" stroke="#865d45" stroke-width="3"/>
<path d="M107 158q-9-31 12-51 30-24 70-12 40 5 48 38l-5 36-12-25-14-22q-40 25-87 19l-4 31z" fill="#554b3d"/>
<path d="M123 173q17-18 38-6m30-1q21-13 35 0" fill="none" stroke="#574234" stroke-width="8" stroke-linecap="round"/>
<path d="M125 182q17-12 32 0-14 12-32 0m66-2q18-13 32-1-15 11-32 1" fill="#e8cc9e" stroke="#79523e" stroke-width="2"/>
<ellipse cx="146" cy="181" rx="4" ry="6" fill="#464536"/><ellipse cx="209" cy="179" rx="4" ry="6" fill="#464536"/>
<path d="M175 177q-4 26-18 43-2 12 17 14 16 0 19-11l-9-19" fill="url(#skin)" stroke="#9a654a" stroke-width="3"/>
<path d="M134 242q19-15 39-4 22-12 43 3-22 2-40 12-17-9-42-11" fill="#66503b"/>
<path d="M151 260q23 11 48-1m-56 14q22 17 44 12M118 202l17 12m-17-4 15 12m70-13 17-11" fill="none" stroke="#9c6b50" stroke-width="2" stroke-linecap="round"/>
<!-- Фетровая шляпа -->
<path d="M103 132q-1-44 22-76 10-15 38-7l23 8 31-9q23-2 31 34l8 44z" fill="url(#hat)" stroke="#634633" stroke-width="3"/>
<path d="M105 112q70-18 145 1l5 16q-76-18-151 7z" fill="#554b39"/>
<path d="M69 138q20-18 91-18 74-4 114 16 14 12-6 19-42-12-95-11-54 0-93 15-23-3-11-21z" fill="url(#hat)" stroke="#674833" stroke-width="3"/>
<path d="M82 141q76-24 174-4" fill="none" stroke="#cf9c6a" stroke-width="2" opacity=".7"/>
`;

const doctor = `
<!-- Халат -->
<path d="M22 445q7-71 44-106l72-39 70-2 69 38q47 28 64 109z" fill="url(#white)" stroke="#83846c" stroke-width="3"/>
<path d="m139 297 37 43 35-43 22 39-52 105-61-107z" fill="#657665"/>
<path d="m151 310 26 25 27-25-6 54-17 67-23-67z" fill="#d4b783"/>
<path d="m133 300-48 29 17 43 25-10-7 25 59 52-27-111zM212 300l48 29-17 43-25-10 7 25-46 52 27-111z" fill="#e6d7b0" stroke="#969579" stroke-width="2.5"/>
<path d="m52 392 22-38 14 80-23 11H25zM271 351q41 23 68 94h-45z" fill="url(#lines)"/>
<!-- Волосы и лицо -->
<path d="M101 145q-16-43 17-71 25-25 65-18 40 1 60 37 12 26 2 71l-17 49-120-8z" fill="#a9a58d" stroke="#85816d" stroke-width="3"/>
<path d="M138 261l-8 46 45 32 39-38-10-48z" fill="url(#skin)" stroke="#91664e" stroke-width="2"/>
<path d="M107 168q-17-8-18 13 0 26 23 31m122-46q20-9 21 14 2 25-22 32" fill="#c18866" stroke="#94654d" stroke-width="3"/>
<path d="M112 137q8-51 63-55 49-2 59 52l-4 78q-2 47-38 72-24 16-53-9-28-23-30-62z" fill="url(#skin)" stroke="#926148" stroke-width="3"/>
<path d="M111 157q-20-26-11-47 2-30 34-43-16 20-14 43l-7 39m103-49q33 5 27 42l-12 22-4-38z" fill="#c9c2a4" stroke="#8d8974" stroke-width="2"/>
<path d="M119 109q7-34 31-41m-39 55q2-31 25-47m99 47-11-20" fill="none" stroke="#e1d6b6" stroke-width="3"/>
<path d="M120 164q17-14 36-3m38-1q17-13 31-1" fill="none" stroke="#82765d" stroke-width="7" stroke-linecap="round"/>
<path d="M123 177q13-8 30 0m43-1q15-9 27 0" fill="none" stroke="#74513d" stroke-width="3"/>
<ellipse cx="141" cy="176" rx="4" ry="5" fill="#504d3c"/><ellipse cx="208" cy="175" rx="4" ry="5" fill="#504d3c"/>
<path d="M174 168q-5 29-16 47 3 10 19 11 15-2 18-11l-12-29" fill="url(#skin)" stroke="#9d6c50" stroke-width="3"/>
<g fill="#c5ceae" fill-opacity=".16" stroke="#675b43" stroke-width="3">
 <ellipse cx="140" cy="181" rx="22" ry="18"/><ellipse cx="209" cy="180" rx="22" ry="18"/>
 <path d="M162 178q12-9 25 0m-69 0-13-8m126 8 10-9" fill="none"/>
</g>
<path d="M139 231q17-9 34 0 18-11 35-2-9 17-33 15-23 1-36-13" fill="#b7a88b" stroke="#8f7f65" stroke-width="2"/>
<path d="M147 253q26 13 49-1m-76-44 17 9m-16 1 13 9m69-12 18-10m-14 17 12-8m-81-76q25-8 47-3" fill="none" stroke="#a67558" stroke-width="2" stroke-linecap="round"/>
<!-- Стетоскоп -->
<path d="M137 312q-34 32-20 75 8 22 22 16 13-5 9-23l-6-29m66-39q31 37 23 70" fill="none" stroke="#46564d" stroke-width="5" stroke-linecap="round"/>
<circle cx="232" cy="388" r="9" fill="#a7a993" stroke="#515d51" stroke-width="3"/>
`;

export { base, sheriff, doctor };

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  for (const [name, figure, title] of [['sheriff', sheriff, 'ШЕРИФ'], ['doctor', doctor, 'ДОКТОР']]) {
    await writeFile(new URL(`./study-${name}.svg`, import.meta.url), base(figure, title));
  }
}
