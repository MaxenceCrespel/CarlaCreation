import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { TrackPageViewDto } from './track.dto';

describe('TrackPageViewDto', () => {
  it('accepts an odd or overlong source (ignored later, never a 400)', async () => {
    for (const source of ['', 'x'.repeat(200), 'pas valide !']) {
      const dto = plainToInstance(TrackPageViewDto, { path: '/', source });
      expect(await validate(dto)).toHaveLength(0);
    }
  });
});
