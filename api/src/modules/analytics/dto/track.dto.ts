import { Transform } from 'class-transformer';
import { IsOptional, IsString, Length, Matches, MaxLength } from 'class-validator';

export const REFERRER_MAX_LENGTH = 2048;

export class TrackPageViewDto {
  @IsString()
  @Length(1, 300)
  @Matches(/^\//, { message: 'path must be a pathname starting with /' })
  path!: string;

  // Lien marqué (?source=instagram…) ; une valeur hors format est ignorée, pas refusée.
  @IsOptional()
  @IsString()
  source?: string;

  // document.referrer de la page d'arrivée : seul le type de site (moteur,
  // réseau, assistant IA…) en est gardé, jamais l'adresse elle-même. La
  // requête de suivi ne porte pas cette information en en-tête : le site
  // envoie Referrer-Policy: no-referrer. Tronqué plutôt que refusé (seul le
  // nom du site compte, et une visite ne doit jamais être perdue sur un 400).
  @IsOptional()
  @IsString()
  @Transform(({ value }) => (typeof value === 'string' ? value.slice(0, REFERRER_MAX_LENGTH) : value))
  @MaxLength(REFERRER_MAX_LENGTH)
  referrer?: string;
}
