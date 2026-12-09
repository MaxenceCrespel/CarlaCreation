import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { REFERRER_MAX_LENGTH, TrackPageViewDto } from './track.dto';

describe('TrackPageViewDto', () => {
  it('accepts an odd or overlong source (ignored later, never a 400)', async () => {
    for (const source of ['', 'x'.repeat(200), 'pas valide !']) {
      const dto = plainToInstance(TrackPageViewDto, { path: '/', source });
      expect(await validate(dto)).toHaveLength(0);
    }
  });

  it('bounds an overlong referrer by truncating it, never with a 400', async () => {
    const dto = plainToInstance(TrackPageViewDto, { path: '/', referrer: `https://chatgpt.com/${'x'.repeat(10_000)}` });
    expect(await validate(dto)).toHaveLength(0);
    expect(dto.referrer).toHaveLength(REFERRER_MAX_LENGTH);
    expect(dto.referrer!.startsWith('https://chatgpt.com/')).toBe(true);
  });

  it('rejects a referrer that is not a string', async () => {
    const dto = plainToInstance(TrackPageViewDto, { path: '/', referrer: 42 });
    expect(await validate(dto)).not.toHaveLength(0);
  });
});
