/** Public allotment-status pages of the common Mainboard registrars (fallback when the source has no link). */
const REGISTRAR_ALLOTMENT_URLS: Array<[RegExp, string, string]> = [
  [/kfin|karvy/i, 'KFin Technologies', 'https://ipostatus.kfintech.com/'],
  [/link\s*intime|mufg|in\.mpms/i, 'MUFG Intime India (Link Intime)', 'https://in.mpms.mufg.com/Initial_Offer/public-issues.html'],
  [/bigshare/i, 'Bigshare Services', 'https://ipo.bigshareonline.com/IPO_Status.html'],
  [/skyline/i, 'Skyline Financial Services', 'https://www.skylinerta.com/ipo.php'],
  [/cameo/i, 'Cameo Corporate Services', 'https://ipostatus1.cameoindia.com/'],
  [/maashitla/i, 'Maashitla Securities', 'https://maashitla.com/allotment-status/public-issues'],
  [/purva/i, 'Purva Sharegistry', 'https://www.purvashare.com/investor-service/ipo-query'],
  [/integrated\s*registry/i, 'Integrated Registry Management Services', 'https://www.integratedregistry.in/'],
];

export function registrarAllotmentUrl(registrarName: string | null | undefined): string | null {
  if (!registrarName) return null;
  const hit = REGISTRAR_ALLOTMENT_URLS.find(([re]) => re.test(registrarName));
  return hit ? hit[2] : null;
}
