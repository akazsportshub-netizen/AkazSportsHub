import { IsIn } from 'class-validator';
import { Body, Controller, Get, HttpCode, Param, ParseUUIDPipe, Patch, Post, Query } from '@nestjs/common';
import { AuthUser } from '../auth/auth.types';
import { CurrentUser, Public, Roles } from '../auth/decorators';
import {
  BrowseProductsDto, CancelOrderDto, CollectDto, CreateProductDto, OrdersQueryDto, PlaceOrderDto, UpdateProductDto,
} from './dto/shop.dto';
import { ShopService } from './shop.service';

/** The venue side of the shop. Every route is limited to venues the caller manages. */
@Roles('VENUE_MANAGER')
@Controller('manager')
export class ShopManagerController {
  constructor(private readonly shop: ShopService) {}

  @Get('venues/:venueId/shop/products')
  products(@Param('venueId', ParseUUIDPipe) venueId: string, @CurrentUser() user: AuthUser) {
    return this.shop.managerProducts(venueId, user);
  }

  @Post('venues/:venueId/shop/products')
  createProduct(@Param('venueId', ParseUUIDPipe) venueId: string, @Body() dto: CreateProductDto, @CurrentUser() user: AuthUser) {
    return this.shop.createProduct(venueId, dto, user);
  }

  @Patch('shop/products/:productId')
  updateProduct(@Param('productId', ParseUUIDPipe) productId: string, @Body() dto: UpdateProductDto, @CurrentUser() user: AuthUser) {
    return this.shop.updateProduct(productId, dto, user);
  }

  @Get('venues/:venueId/shop/orders')
  orders(@Param('venueId', ParseUUIDPipe) venueId: string, @Query() query: OrdersQueryDto, @CurrentUser() user: AuthUser) {
    return this.shop.managerOrders(venueId, query, user);
  }

  @Post('shop/orders/:orderId/ready')
  @HttpCode(200)
  ready(@Param('orderId', ParseUUIDPipe) orderId: string, @CurrentUser() user: AuthUser) {
    return this.shop.markReady(orderId, user);
  }

  @Post('shop/orders/:orderId/collect')
  @HttpCode(200)
  collect(@Param('orderId', ParseUUIDPipe) orderId: string, @Body() dto: CollectDto, @CurrentUser() user: AuthUser) {
    return this.shop.collect(orderId, dto.code, user);
  }

  @Post('shop/orders/:orderId/cancel')
  @HttpCode(200)
  cancel(@Param('orderId', ParseUUIDPipe) orderId: string, @Body() dto: CancelOrderDto, @CurrentUser() user: AuthUser) {
    return this.shop.managerCancel(orderId, dto.reason, user);
  }
}

/** The customer side: browse gear, order, follow and cancel orders. Any signed-in user. */
@Controller('shop')
export class ShopController {
  constructor(private readonly shop: ShopService) {}

  @Get('products')
  browse(@Query() query: BrowseProductsDto) {
    return this.shop.browse(query);
  }

  @Post('orders')
  place(@Body() dto: PlaceOrderDto, @CurrentUser() user: AuthUser) {
    return this.shop.placeOrder(dto, user);
  }

  @Get('orders')
  mine(@CurrentUser() user: AuthUser) {
    return this.shop.myOrders(user);
  }

  @Get('orders/:orderId')
  one(@Param('orderId', ParseUUIDPipe) orderId: string, @CurrentUser() user: AuthUser) {
    return this.shop.myOrder(orderId, user);
  }

  @Post('orders/:orderId/cancel')
  @HttpCode(200)
  cancel(@Param('orderId', ParseUUIDPipe) orderId: string, @CurrentUser() user: AuthUser) {
    return this.shop.cancelMine(orderId, user);
  }

  /** Opens the provider's payment page for an unpaid order. */
  @Post('orders/:orderId/pay')
  pay(@Param('orderId', ParseUUIDPipe) orderId: string, @CurrentUser() user: AuthUser) {
    return this.shop.startPayment(orderId, user);
  }
}

class SimulateDto {
  @IsIn(['CAPTURED', 'FAILED'])
  outcome!: 'CAPTURED' | 'FAILED';
}

/** Stand-in for the provider's payment page and webhook while PAYMENT_PROVIDER=mock. Answers 404 otherwise. */
@Public()
@Controller('dev/shop')
export class DevShopController {
  constructor(private readonly shop: ShopService) {}

  @Post('payments/:paymentId/simulate')
  @HttpCode(200)
  async simulate(@Param('paymentId', ParseUUIDPipe) paymentId: string, @Body() body: SimulateDto) {
    return { outcome: await this.shop.simulatePayment(paymentId, body.outcome) };
  }
}
