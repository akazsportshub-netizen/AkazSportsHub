import { Type } from 'class-transformer';
import { ArrayMaxSize, ArrayMinSize, IsArray, IsBoolean, IsIn, IsInt, IsOptional, IsString, IsUUID, Matches, Max, MaxLength, Min, MinLength, ValidateNested } from 'class-validator';

export class CreateProductDto {
  @IsString() @MinLength(1) @MaxLength(80) name!: string;
  @IsOptional() @IsString() @MaxLength(500) description?: string;
  @IsOptional() @IsString() @MaxLength(40) category?: string;
  /** Minor units: 12000 is 120.00 in a two-decimal currency. */
  @IsInt() @Min(1) @Max(100_000_000) price_minor!: number;
  @IsInt() @Min(0) @Max(100_000) stock!: number;
}

export class UpdateProductDto {
  @IsOptional() @IsString() @MinLength(1) @MaxLength(80) name?: string;
  @IsOptional() @IsString() @MaxLength(500) description?: string;
  @IsOptional() @IsString() @MaxLength(40) category?: string;
  @IsOptional() @IsInt() @Min(1) @Max(100_000_000) price_minor?: number;
  /** The number now on the shelf and not promised to an open order. */
  @IsOptional() @IsInt() @Min(0) @Max(100_000) stock?: number;
  @IsOptional() @IsBoolean() is_active?: boolean;
}

export class BrowseProductsDto {
  @IsOptional() @IsUUID() venue_id?: string;
  @IsOptional() @IsString() @MaxLength(60) q?: string;
}

export class OrderLineDto {
  @IsUUID() product_id!: string;
  @IsInt() @Min(1) @Max(20) quantity!: number;
}

export class PlaceOrderDto {
  @IsUUID() venue_id!: string;
  @IsArray() @ArrayMinSize(1) @ArrayMaxSize(40) @ValidateNested({ each: true }) @Type(() => OrderLineDto)
  items!: OrderLineDto[];
}

export class OrdersQueryDto {
  @IsOptional() @IsIn(['PENDING_PAYMENT', 'PAID', 'READY', 'COLLECTED', 'CANCELLED', 'EXPIRED']) status?: string;
}

export class CollectDto {
  @Matches(/^\d{6}$/, { message: 'code must be the 6 digits shown on the customer\'s order' }) code!: string;
}

export class CancelOrderDto {
  @IsOptional() @IsString() @MaxLength(200) reason?: string;
}
