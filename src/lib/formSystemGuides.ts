// What CortIQ does for each form system. Only what is built: no field, key or webhook address that nothing reads.
export interface FormSystemGuide { name: string; steps: string[]; noConnection?: true }

const install = 'Install the CortIQ tracking script or WordPress plugin on the pages with the form.';
const measured = 'Starts, abandoned and submitted forms are measured after the visitor has accepted analytics, and are shown under Overview.';
const goal = 'To count a submission as a conversion, create a goal under Conversion Goals. Forms found on your site are listed there.';
const standard = [install, measured, goal];

export const FORM_SYSTEM_GUIDES: Record<string, FormSystemGuide> = {
  contact_form_7: { name: 'Contact Form 7', steps: standard },
  gravity_forms: { name: 'Gravity Forms', steps: standard },
  woocommerce: { name: 'WooCommerce', steps: standard },
  custom: { name: 'Custom form', steps: standard },
  hubspot: {
    name: 'HubSpot',
    steps: [install, goal, 'To send lead quality from HubSpot back to CortIQ, set up the connection under Settings → Integrations → HubSpot.'],
  },
  sentrisk: {
    name: 'SentriSK',
    steps: [
      'Embed the form with the SentriSK WordPress plugin ([sentrisk_form id="..."]), the SentriSK block, or sentrisk-embed.js.',
      'Install the CortIQ tracking script (5.5.4 or later) or the CortIQ WordPress plugin on the same pages.',
      'No API key is needed: the form reports each submission to the CortIQ tracker on the page, which records it as a form conversion.',
      'Forms are found automatically under Conversion Goals; give them a label there.',
      'Drop-off per field is not available: the form runs in a SentriSK iframe, so CortIQ sees submissions, not individual fields.',
    ],
  },
  salesforce: { name: 'Salesforce', noConnection: true, steps: standard },
  eloqua: { name: 'Oracle Eloqua', noConnection: true, steps: standard },
};
