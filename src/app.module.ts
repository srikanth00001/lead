import { Module } from '@nestjs/common';
   import { ConfigModule } from '@nestjs/config';
   import { AuthModule } from './auth/auth.module';
   import { ClientsModule, Transport } from '@nestjs/microservices';

   @Module({
     imports: [
       ConfigModule.forRoot({ isGlobal: true }),
       ClientsModule.register([
         {
           name: 'USER_SERVICE',
           transport: Transport.TCP,
           options: {
             host: 'localhost',
             port: 3003,
           },
         },
       ]),
       AuthModule,
     ],
   })
   export class AppModule {}