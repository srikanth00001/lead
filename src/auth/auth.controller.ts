import { Controller, Post, Body, Get, Query } from '@nestjs/common';
import { AuthService } from './auth.service';
import { RegisterDto, LoginDto, RefreshTokenDto, ForgotPasswordDto, VerifyOtpDto, ResetPasswordDto } from './dto/auth.dto';
import { get } from 'http';

@Controller('auth')
export class AuthController {
  constructor(private readonly authService: AuthService) {}

  @Get()
  testMessage(): string {
    return this.authService.testMessage();
  }

  @Post('register')
  async register(@Body() userData: RegisterDto) {
    return this.authService.register(userData);
  }

  @Post('login')
  async login(@Body() loginData: LoginDto) {
    return this.authService.login(loginData.email, loginData.password);
  }

  @Get('verify-email')
  async verifyEmail(@Query('token') token: string) {
    return this.authService.verifyEmail(token);
  }

  @Post('refresh')
  async refresh(@Body() refreshData: RefreshTokenDto) {
    return this.authService.refreshToken(refreshData.refreshToken);
  }

  @Post('forgot-password')
  async forgotPassword(@Body() forgotData: ForgotPasswordDto) {
    return this.authService.forgotPassword(forgotData.contact);
  }

  @Post('verify-otp')
  async verifyOtp(@Body() verifyData: VerifyOtpDto) {
    return this.authService.verifyOtp(verifyData.contact, verifyData.otp);
  }

  @Post('reset-password')
  async resetPassword(@Body() resetData: ResetPasswordDto) {
    return this.authService.resetPassword(resetData.resetToken, resetData.newPassword, resetData.confirmPassword);
  }
}