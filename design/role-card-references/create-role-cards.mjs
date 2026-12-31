import { mkdir, writeFile } from 'node:fs/promises';
import { base, sheriff, doctor } from './create-studies.mjs';

// Портреты рисуются в координатах 360 × 500. Рамка и бумага общие.
const face = (variant, role) => {
  const woman = variant === 'woman';
  const hair = role === 'doctor' ? '#b4ae94' : role === 'don' ? '#49443b' : '#514033';
  return `
  ${woman ? `<path d="M99 161q-24-58 14-91 41-40 93-17 52 22 43 95l10 101-47 31-109-19-17-30z" fill="${hair}" stroke="#604839" stroke-width="3"/>` : ''}
  <path d="m142 254-9 51 43 37 40-39-13-51z" fill="url(#skin)" stroke="#91644a" stroke-width="3"/>
  <path d="M108 160q-24-8-21 18 2 23 24 33m118-51q23-11 24 15 0 23-23 35" fill="#bd8361" stroke="#84593f" stroke-width="3"/>
  <path d="${woman ? 'M106 136q12-52 69-54 58 1 63 55l-9 82q-9 42-52 70-37-13-60-57z' : 'M104 137q8-50 69-53 57 0 65 51l-9 85-21 47-32 25-38-23-30-51z'}" fill="url(#skin)" stroke="#84583f" stroke-width="3"/>
  <path d="${woman ? 'M102 161q-15-32 4-70 22-40 66-40 57-5 70 45 8 33-7 62l-8-26q-27-9-47-36-26 39-72 46z' : 'M103 166q-13-26-6-50 4-38 38-52 45-21 79 4 35 16 30 67l-9 30-9-42q-39 7-71-24-23 26-46 32z'}" fill="${hair}" stroke="#594437" stroke-width="3"/>
  <path d="M111 111q20-34 52-41m-40 41q24-26 45-33m26-9q24 12 35 39" fill="none" stroke="#c2a17b" stroke-width="3" opacity=".6"/>
  <path d="M119 165q18-15 38-4m37-1q20-13 34 0" fill="none" stroke="${hair}" stroke-width="${woman ? 5 : 8}" stroke-linecap="round"/>
  <path d="M120 178q16-11 34 0-16 10-34 0m75-1q17-11 31-1-14 10-31 1" fill="#ead1a4" stroke="#80583e" stroke-width="2"/>
  <ellipse cx="142" cy="177" rx="4" ry="6" fill="#494b37"/><ellipse cx="212" cy="176" rx="4" ry="6" fill="#494b37"/>
  <path d="M174 170q-4 28-17 44 0 13 19 14 16-2 19-13l-10-25" fill="url(#skin)" stroke="#956347" stroke-width="3"/>
  <path d="M146 248q25 13 54-1m-48 15q21 12 42 0M118 203l17 11m-15-3 12 11m66-9 21-13" fill="none" stroke="#9d694e" stroke-width="2.5" stroke-linecap="round"/>
  ${woman ? '<circle cx="106" cy="209" r="5" fill="#c39d53"/><circle cx="238" cy="208" r="5" fill="#c39d53"/>' : ''}
  ${role === 'doctor' ? '<g fill="none" stroke="#65583f" stroke-width="3"><ellipse cx="140" cy="181" rx="23" ry="18"/><ellipse cx="211" cy="180" rx="23" ry="18"/><path d="M163 178q13-8 25 0"/></g>' : ''}
  ${role === 'don' && !woman ? '<path d="M139 238q18-10 36-3 21-10 38 2-21 0-38 11-17-9-36-10" fill="#574234"/>' : ''}
  ${role === 'don' ? '<path d="M121 145q18-9 35-8m36 0q17-3 31 5M128 151q15-6 27-5" fill="none" stroke="#a17155" stroke-width="2"/>' : ''}
  ${role === 'mafia' ? '<path d="m103 145 7 39 7 8-3-39zm127-2-6 39-7 10 4-40z" fill="#514034"/><path d="M151 247q23 2 45-5" fill="none" stroke="#79503e" stroke-width="3"/>' : ''}
  ${role === 'sheriff' && woman ? '<path d="M103 123q0-45 27-69 20-13 48 3 36-17 55 8 13 25 17 58z" fill="url(#hat)" stroke="#674833" stroke-width="3"/><path d="M104 110q69-14 143 0l4 14q-76-14-147 2z" fill="#554b39"/><path d="M72 135q49-22 108-16 72-3 105 17-17 15-45 11-62-14-140 5-24 0-28-17z" fill="url(#hat)" stroke="#674833" stroke-width="3"/>' : ''}
  `;
};

const jacket = (role) => role === 'civilian' ? `
  <path d="M24 445q8-76 48-106l65-39 76-2 63 38q47 28 60 109z" fill="url(#coat)" stroke="#45594f" stroke-width="3"/>
  <path d="m137 295 42 42 33-42 12 25-43 44-54-42z" fill="#d0b486" stroke="#947650" stroke-width="2"/>
  <path d="m126 310 52 37 40-38 10 17-49 47-63-46z" fill="#a27450" stroke="#72563d" stroke-width="3"/>
  <path d="M46 401q17-44 43-56l25 56-10 44H25zm219-52q43 26 70 96h-66z" fill="url(#lines)"/>
  <path d="m178 373 19 72" fill="none" stroke="#76583f" stroke-width="3"/>
` : `
  <path d="M23 445q6-75 47-106l72-40 66-1 69 39q45 27 62 108z" fill="url(#coat)" stroke="#344438" stroke-width="3"/>
  <path d="m139 298 38 43 34-43 20 37-52 106-61-107z" fill="#e1ca9d"/>
  <path d="m167 334 12 7 12-7-5 26 10 54-17 25-13-27 9-52z" fill="${role === 'mafia' ? '#853e38' : '#765641'}"/>
  <path d="m133 300-49 30 18 43 25-10-8 25 61 52-28-112zM211 300l51 30-19 43-25-10 8 25-46 52 26-112z" fill="#657661" stroke="#394b3d" stroke-width="3"/>
  <path d="M26 435q8-54 43-82l28 45-17 47H25zm234-82q52 29 75 92h-66l-27-49z" fill="url(#lines)"/>
  ${role === 'don' ? '<circle cx="239" cy="350" r="8" fill="#c6a557" stroke="#725732" stroke-width="2"/>' : ''}
  ${role === 'mafia' ? '<path d="m233 342 15 3-9 15-9-9z" fill="#984b40" stroke="#694337" stroke-width="2"/>' : ''}
  `;

const maleFaceFromStudy = (figure) => figure;
const entries = [
  ['civilian', 'МИРНЫЙ', null], ['mafia', 'МАФИЯ', null], ['don', 'ДОН', null],
  ['sheriff', 'ШЕРИФ', sheriff], ['doctor', 'ДОКТОР', doctor],
];
const destination = new URL('../../apps/web/public/role-cards/', import.meta.url);
await mkdir(destination, { recursive: true });
for (const [role, title, study] of entries) {
  for (const variant of ['man', 'woman']) {
    let figure;
    if (study && variant === 'man') {
      figure = maleFaceFromStudy(study);
    } else if (role === 'doctor') {
      const body = doctor.slice(0, doctor.indexOf('<!-- Волосы и лицо -->'));
      const stethoscope = doctor.slice(doctor.indexOf('<!-- Стетоскоп -->'));
      figure = body + face(variant, role) + stethoscope;
    } else if (role === 'sheriff') {
      const body = sheriff.slice(0, sheriff.indexOf('<!-- Лицо -->'));
      figure = body + face(variant, role);
    } else {
      figure = jacket(role) + face(variant, role);
    }
    await writeFile(new URL(`${role}-${variant}.svg`, destination), base(figure, title));
  }
}
