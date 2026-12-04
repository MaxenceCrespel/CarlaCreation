import { normalizeCampaign } from './traffic-campaign';

describe('normalizeCampaign', () => {
  it('keeps a short lowercase word', () => {
    expect(normalizeCampaign('instagram')).toBe('instagram');
    expect(normalizeCampaign(' Facebook ')).toBe('facebook');
    expect(normalizeCampaign('fiche-google_2')).toBe('fiche-google_2');
  });

  it('groups common variants under one name', () => {
    expect(normalizeCampaign('insta')).toBe('instagram');
    expect(normalizeCampaign('FB')).toBe('facebook');
    expect(normalizeCampaign('google')).toBe('gbp');
    expect(normalizeCampaign('maps')).toBe('gbp');
  });

  it('ignores anything else', () => {
    expect(normalizeCampaign(undefined)).toBeNull();
    expect(normalizeCampaign('')).toBeNull();
    expect(normalizeCampaign('<script>')).toBeNull();
    expect(normalizeCampaign('a b')).toBeNull();
    expect(normalizeCampaign('x'.repeat(31))).toBeNull();
  });
});
