import { IsOptional, IsString, Length, Matches } from 'class-validator';

export class TrackPageViewDto {
  @IsString()
  @Length(1, 300)
  @Matches(/^\//, { message: 'path must be a pathname starting with /' })
  path!: string;

  // Lien marqué (?source=instagram…) ; une valeur hors format est ignorée, pas refusée.
  @IsOptional()
  @IsString()
  @Length(1, 30)
  source?: string;
}
