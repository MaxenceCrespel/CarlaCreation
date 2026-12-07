import { IsBoolean, IsInt, IsOptional, IsString, Length, Matches, Max, Min, ValidateIf } from 'class-validator';

export class CreatePromotionDto {
  @IsString()
  @Length(1, 100)
  label!: string;

  // Une réduction en pourcentage, OU un bon en euros (amountCents).
  @ValidateIf((o) => o.amountCents === undefined)
  @IsInt()
  @Min(1)
  @Max(100)
  discountPercent?: number;

  // Bon en euros (concours, cadeau) : toujours un code, à usage unique.
  // De 1 € à 1 000 €.
  @IsOptional()
  @IsInt()
  @Min(100)
  @Max(100_000)
  amountCents?: number;

  @IsOptional()
  @IsBoolean()
  requiresCode?: boolean;

  // Required when requiresCode is true (a bon without a code gets a random one).
  @ValidateIf((o) => o.requiresCode === true || (o.amountCents !== undefined && o.code))
  @IsString()
  @Length(3, 30)
  code?: string;

  // Bon en euros : dernier jour de validité (AAAA-MM-JJ), facultatif.
  @IsOptional()
  @Matches(/^\d{4}-\d{2}-\d{2}$/, { message: "La date d'expiration doit être au format AAAA-MM-JJ." })
  expiresOn?: string;
}

export class UpdatePromotionDto {
  @IsOptional()
  @IsString()
  @Length(1, 100)
  label?: string;

  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(100)
  discountPercent?: number;

  @IsOptional()
  @IsBoolean()
  active?: boolean;

  @IsOptional()
  @IsString()
  @Length(3, 30)
  code?: string;
}
