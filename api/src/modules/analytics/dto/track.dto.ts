import { IsOptional, IsString, Length, Matches } from 'class-validator';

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
  // envoie Referrer-Policy: no-referrer.
  @IsOptional()
  @IsString()
  referrer?: string;
}
