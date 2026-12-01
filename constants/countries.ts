/** Countries and US states, for the pickers. The server's list is public.country_rules. */
export type Place = { code: string; name: string };

const parse = (s: string): Place[] =>
  s.split('|').map((x) => ({ code: x.slice(0, 2), name: x.slice(3) }));

export const COUNTRIES = parse(
    'AF:Afghanistan|AX:Åland Islands|AL:Albania|DZ:Algeria|AS:American Samoa|AD:Andorra|AO:Angola|AI:Anguilla|' +
    'AG:Antigua & Barbuda|AR:Argentina|AM:Armenia|AW:Aruba|AU:Australia|AT:Austria|AZ:Azerbaijan|BS:Bahamas|' +
    'BH:Bahrain|BD:Bangladesh|BB:Barbados|BY:Belarus|BE:Belgium|BZ:Belize|BJ:Benin|BM:Bermuda|BT:Bhutan|' +
    'BO:Bolivia|BA:Bosnia & Herzegovina|BW:Botswana|BR:Brazil|IO:British Indian Ocean Territory|' +
    'VG:British Virgin Islands|BN:Brunei|BG:Bulgaria|BF:Burkina Faso|BI:Burundi|KH:Cambodia|CM:Cameroon|' +
    'CA:Canada|CV:Cape Verde|BQ:Caribbean Netherlands|KY:Cayman Islands|CF:Central African Republic|TD:Chad|' +
    'CL:Chile|CN:China|CX:Christmas Island|CC:Cocos (Keeling) Islands|CO:Colombia|KM:Comoros|' +
    'CD:Congo (Democratic Republic)|CG:Congo (Republic)|CK:Cook Islands|CR:Costa Rica|HR:Croatia|CU:Cuba|' +
    'CW:Curaçao|CY:Cyprus|CZ:Czechia|CI:Côte d’Ivoire|DK:Denmark|DJ:Djibouti|DM:Dominica|' +
    'DO:Dominican Republic|EC:Ecuador|EG:Egypt|SV:El Salvador|GQ:Equatorial Guinea|ER:Eritrea|EE:Estonia|' +
    'SZ:Eswatini|ET:Ethiopia|FK:Falkland Islands|FO:Faroe Islands|FJ:Fiji|FI:Finland|FR:France|' +
    'GF:French Guiana|PF:French Polynesia|GA:Gabon|GM:Gambia|GE:Georgia|DE:Germany|GH:Ghana|GI:Gibraltar|' +
    'GR:Greece|GL:Greenland|GD:Grenada|GP:Guadeloupe|GU:Guam|GT:Guatemala|GG:Guernsey|GN:Guinea|' +
    'GW:Guinea-Bissau|GY:Guyana|HT:Haiti|HN:Honduras|HK:Hong Kong|HU:Hungary|IS:Iceland|IN:India|ID:Indonesia|' +
    'IR:Iran|IQ:Iraq|IE:Ireland|IM:Isle of Man|IL:Israel|IT:Italy|JM:Jamaica|JP:Japan|JE:Jersey|JO:Jordan|' +
    'KZ:Kazakhstan|KE:Kenya|KI:Kiribati|XK:Kosovo|KW:Kuwait|KG:Kyrgyzstan|LA:Laos|LV:Latvia|LB:Lebanon|' +
    'LS:Lesotho|LR:Liberia|LY:Libya|LI:Liechtenstein|LT:Lithuania|LU:Luxembourg|MO:Macao|MG:Madagascar|' +
    'MW:Malawi|MY:Malaysia|MV:Maldives|ML:Mali|MT:Malta|MH:Marshall Islands|MQ:Martinique|MR:Mauritania|' +
    'MU:Mauritius|YT:Mayotte|MX:Mexico|FM:Micronesia|MD:Moldova|MC:Monaco|MN:Mongolia|ME:Montenegro|' +
    'MS:Montserrat|MA:Morocco|MZ:Mozambique|MM:Myanmar|NA:Namibia|NR:Nauru|NP:Nepal|NL:Netherlands|' +
    'NC:New Caledonia|NZ:New Zealand|NI:Nicaragua|NE:Niger|NG:Nigeria|NU:Niue|NF:Norfolk Island|' +
    'KP:North Korea|MK:North Macedonia|MP:Northern Mariana Islands|NO:Norway|OM:Oman|PK:Pakistan|PW:Palau|' +
    'PS:Palestine|PA:Panama|PG:Papua New Guinea|PY:Paraguay|PE:Peru|PH:Philippines|PN:Pitcairn Islands|' +
    'PL:Poland|PT:Portugal|PR:Puerto Rico|QA:Qatar|RO:Romania|RU:Russia|RW:Rwanda|RE:Réunion|WS:Samoa|' +
    'SM:San Marino|SA:Saudi Arabia|SN:Senegal|RS:Serbia|SC:Seychelles|SL:Sierra Leone|SG:Singapore|' +
    'SX:Sint Maarten|SK:Slovakia|SI:Slovenia|SB:Solomon Islands|SO:Somalia|ZA:South Africa|' +
    'GS:South Georgia & South Sandwich Islands|KR:South Korea|SS:South Sudan|ES:Spain|LK:Sri Lanka|' +
    'BL:St Barthélemy|SH:St Helena|KN:St Kitts & Nevis|LC:St Lucia|MF:St Martin|PM:St Pierre & Miquelon|' +
    'VC:St Vincent & the Grenadines|SD:Sudan|SR:Suriname|SJ:Svalbard & Jan Mayen|SE:Sweden|CH:Switzerland|' +
    'SY:Syria|ST:São Tomé & Príncipe|TW:Taiwan|TJ:Tajikistan|TZ:Tanzania|TH:Thailand|TL:Timor-Leste|TG:Togo|' +
    'TK:Tokelau|TO:Tonga|TT:Trinidad & Tobago|TN:Tunisia|TR:Turkey|TM:Turkmenistan|TC:Turks & Caicos Islands|' +
    'TV:Tuvalu|VI:US Virgin Islands|UG:Uganda|UA:Ukraine|AE:United Arab Emirates|GB:United Kingdom|' +
    'US:United States|UY:Uruguay|UZ:Uzbekistan|VU:Vanuatu|VA:Vatican City|VE:Venezuela|VN:Vietnam|' +
    'WF:Wallis & Futuna|EH:Western Sahara|YE:Yemen|ZM:Zambia|ZW:Zimbabwe',
);

export const US_STATES = parse(
    'AL:Alabama|AK:Alaska|AZ:Arizona|AR:Arkansas|CA:California|CO:Colorado|CT:Connecticut|DE:Delaware|' +
    'DC:District of Columbia|FL:Florida|GA:Georgia|HI:Hawaii|ID:Idaho|IL:Illinois|IN:Indiana|IA:Iowa|' +
    'KS:Kansas|KY:Kentucky|LA:Louisiana|ME:Maine|MD:Maryland|MA:Massachusetts|MI:Michigan|MN:Minnesota|' +
    'MS:Mississippi|MO:Missouri|MT:Montana|NE:Nebraska|NV:Nevada|NH:New Hampshire|NJ:New Jersey|NM:New Mexico|' +
    'NY:New York|NC:North Carolina|ND:North Dakota|OH:Ohio|OK:Oklahoma|OR:Oregon|PA:Pennsylvania|' +
    'RI:Rhode Island|SC:South Carolina|SD:South Dakota|TN:Tennessee|TX:Texas|UT:Utah|VT:Vermont|VA:Virginia|' +
    'WA:Washington|WV:West Virginia|WI:Wisconsin|WY:Wyoming',
);

const NAMES = new Map(COUNTRIES.map((c) => [c.code, c.name]));
export const countryName = (code: string | null | undefined) => (code ? (NAMES.get(code) ?? code) : '');
/** "the United Kingdom", "Australia": as it reads mid-sentence. */
export const inSentence = (code: string) => {
  const n = countryName(code);
  return /^(United|Isle of|Netherlands|Philippines|Bahamas|Gambia|Maldives|Comoros|Seychelles|Czech|Central African|British|US |Falkland|Faroe|Cayman|Cook|Marshall|Solomon|Northern Mariana|Pitcairn|Turks|Cocos|Åland)/.test(n)
    ? `the ${n}`
    : n;
};
export const isCountry = (code: string | null | undefined): code is string => !!code && NAMES.has(code);
