import { Module } from '@nestjs/common';
   import { AuthService } from './auth.service';
   import { AuthController } from './auth.controller';
   import { JwtModule } from '@nestjs/jwt';
   import { ConfigModule, ConfigService } from '@nestjs/config';
   import { JwtStrategy } from './jwt.strategy';
   import { ClientsModule, Transport } from '@nestjs/microservices';

   @Module({
     imports: [
       ConfigModule,
       JwtModule.registerAsync({
         imports: [ConfigModule],
         useFactory: async (configService: ConfigService) => ({
           secret: 'JWT_SECRET',
           signOptions: { expiresIn: '15m' },
         }),
         inject: [ConfigService],
       }),
       ClientsModule.register([
         {
           name: 'USER_SERVICE',
           transport: Transport.TCP,
           options: {
             host: 'localhost',
             port: 3005,
           },
         },
       ]),
     ],
     controllers: [AuthController],
     providers: [AuthService, JwtStrategy],
     exports: [AuthService],
   })
   export class AuthModule {}