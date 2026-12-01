/**
 * What a company number is called, and who keeps it, by country. Only the UK's is checked
 * automatically (lib/company-lookup.ts); for the rest the team looks it up.
 */
type Register = { label: string; from: string };

const REGISTERS: Record<string, Register> = {
  GB: { label: 'Company number', from: 'Companies House' },
  PK: { label: 'SECP number (CUIN)', from: 'the SECP register' },
  US: { label: 'State file number', from: 'your state’s business register' },
  IE: { label: 'CRO number', from: 'the Companies Registration Office' },
  IN: { label: 'CIN or LLPIN', from: 'the MCA register' },
  BD: { label: 'RJSC number', from: 'the RJSC register' },
  AE: { label: 'Trade licence number', from: 'your emirate’s or free zone’s register' },
  SA: { label: 'Commercial registration number', from: 'the Ministry of Commerce register' },
  AU: { label: 'ACN or ABN', from: 'the ABN register' },
  NZ: { label: 'NZBN or company number', from: 'the Companies Office' },
  CA: { label: 'Corporation number', from: 'your federal or provincial register' },
  FR: { label: 'SIREN or SIRET', from: 'the Sirene register' },
  DE: { label: 'Handelsregister number', from: 'the Handelsregister' },
  ES: { label: 'NIF', from: 'the Registro Mercantil' },
  IT: { label: 'Codice fiscale or REA number', from: 'the Registro Imprese' },
  NL: { label: 'KVK number', from: 'the KVK register' },
  NG: { label: 'RC number', from: 'the CAC register' },
  ZA: { label: 'CIPC registration number', from: 'the CIPC register' },
};

export const registerFor = (country: string): Register =>
  REGISTERS[country] ?? { label: 'Company number', from: 'your country’s company register' };
