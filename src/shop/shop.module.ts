import { Module } from '@nestjs/common';
import { PaymentsModule } from '../payments/payments.module';
import { DevShopController, ShopController, ShopManagerController } from './shop.controller';
import { ShopService } from './shop.service';

@Module({ imports: [PaymentsModule], controllers: [ShopManagerController, ShopController, DevShopController], providers: [ShopService] })
export class ShopModule {}
