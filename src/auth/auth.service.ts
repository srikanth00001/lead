import { Injectable, UnauthorizedException, BadRequestException, ConflictException, Inject } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import * as bcrypt from 'bcrypt';
import * as nodemailer from 'nodemailer';
import { v4 as uuidv4 } from 'uuid';
import { RegisterDto, LoginDto, RefreshTokenDto, ForgotPasswordDto, VerifyOtpDto, ResetPasswordDto } from './dto/auth.dto';
import { ClientProxy, ClientProxyFactory, Transport } from '@nestjs/microservices';

@Injectable()
export class AuthService {
  private userServiceClient: ClientProxy;

  constructor(
    private jwtService: JwtService,
    @Inject('USER_SERVICE') private readonly client: ClientProxy,
  ) {
    this.userServiceClient = ClientProxyFactory.create({
      transport: Transport.TCP,
      options: {
        host: 'localhost',
        port: 3003,
      },
    });
  }

  async sendWithRetry(pattern: any, data: any, retries = 3, delay = 1000) {
    for (let attempt = 1; attempt <= retries; attempt++) {
      try {
        console.log(`Sending ${pattern.cmd}, attempt ${attempt}, data:`, data);
        return await this.userServiceClient.send(pattern, data).toPromise();
      } catch (error) {
        console.error(`Attempt ${attempt} failed for ${pattern.cmd}:`, error.message);
        if (attempt === retries) throw new BadRequestException(`Failed to execute ${pattern.cmd}: ${error.message}`);
        await new Promise((resolve) => setTimeout(resolve, delay));
      }
    }
  }

  async register(userData: RegisterDto) {
    const { firstName, lastName, email, password, mobileNumber, address, city, state, country, roleId } = userData;

    const existingUser = await this.sendWithRetry({ cmd: 'findUserByEmailOrMobile' }, { email, mobileNumber });
    if (existingUser) {
      throw new ConflictException('Email or mobile number already exists');
    }

    const hashedPassword = await bcrypt.hash(password, 10);

    let role;
    if (roleId) {
      role = await this.sendWithRetry({ cmd: 'findRoleById' }, roleId);
      if (!role) {
        throw new BadRequestException('Invalid role ID');
      }
    } else {
      role = await this.sendWithRetry({ cmd: 'findRoleByName' }, 'customer');
      if (!role) {
        throw new BadRequestException('Customer role not found');
      }
    }

    const user = {
      firstName,
      lastName,
      email,
      password: hashedPassword,
      mobileNumber,
      address,
      city,
      state,
      country,
      role,
    };

    const savedUser = await this.sendWithRetry({ cmd: 'saveUser' }, user);
    await this.sendVerificationEmail(savedUser);

    return { message: 'Registration successful! Please verify your email to login.' };
  }

  async login(email: string, password: string) {
    console.log('Login attempt for email:', email);
    try {
      const user = await this.sendWithRetry({ cmd: 'findUserByEmail' }, email);
      console.log('User retrieved:', user);

      const debugInfo: any = {
        email,
        providedPassword: password,
        storedPasswordHash: user ? user.password : null,
        userFound: !!user,
      };

      if (!user) {
        debugInfo.error = 'User not found';
        console.log('User not found for email:', email);
        return { message: 'Invalid credentials', debug: debugInfo };
      }

      const isPasswordMatch = await bcrypt.compare(password, user.password);
      debugInfo.passwordMatch = isPasswordMatch;
      console.log('Password match:', isPasswordMatch, 'Provided password:', password, 'Stored hash:', user.password);

      if (!isPasswordMatch) {
        debugInfo.error = 'Password mismatch';
        console.log('Password mismatch for user:', email);
        return { message: 'Invalid credentials', debug: debugInfo };
      }

      debugInfo.isEmailVerified = user.isEmailVerified;
      console.log('Checking email verification for user:', email, 'isEmailVerified:', user.isEmailVerified);
      if (!user.isEmailVerified) {
        debugInfo.error = 'Email not verified';
        return { message: 'Email not verified. Please verify your email', debug: debugInfo };
      }

      debugInfo.role = user.role;
      console.log('Checking role for user:', email, 'Role:', user.role);
      if (!user.role) {
        debugInfo.error = 'User has no assigned role';
        return { message: 'User has no assigned role', debug: debugInfo };
      }

      console.log('Updating lastLogin for user:', email);
      await this.sendWithRetry({ cmd: 'updateUserByMicroservice' }, { id: user.id, lastLogin: new Date() });

      console.log('Generating tokens for user:', email);
      const tokens = await this.generateTokens(user);
      return { ...tokens, debug: debugInfo };
    } catch (error) {
      console.error('Login error:', error.message, error.stack);
      throw error;
    }
  }

  async verifyEmail(token: string) {
    const user = await this.sendWithRetry({ cmd: 'findUserByEmailVerificationToken' }, token);
    if (!user) {
      throw new BadRequestException('Invalid verification token');
    }

    await this.sendWithRetry({ cmd: 'updateUserByMicroservice' }, { id: user.id, isEmailVerified: true, emailVerificationToken: null });

    return { message: 'Email verified successfully' };
  }

  private async sendVerificationEmail(user: any) {
    const token = uuidv4();
    await this.sendWithRetry({ cmd: 'updateUserByMicroservice' }, { id: user.id, emailVerificationToken: token });

    const verificationUrl = `http://localhost:3001/api/auth/verify-email?token=${token}`;
    const emailContent = `
      Dear ${user.firstName} ${user.lastName},

      Welcome to our platform! To complete your registration and activate your account, please verify your email address.

      Please click the following link to verify your email:
      ${verificationUrl}

      If you did not create an account with us, please ignore this email.

      Thank you,
      Your Team
    `;

    const transporter = nodemailer.createTransport({
      service: 'gmail',
      auth: {
        user: process.env.EMAIL_USER,
        pass: process.env.EMAIL_PASS,
      },
    });

    const mailOptions = {
      from: process.env.EMAIL_USER,
      to: user.email,
      subject: 'Verify Your Email Address to Complete Registration',
      text: emailContent,
    };

    try {
      await transporter.sendMail(mailOptions);
    } catch (error) {
      console.error('Error sending verification email:', error);
      throw new BadRequestException('Failed to send verification email');
    }
  }

  async refreshToken(refreshToken: string) {
    try {
      const payload = await this.jwtService.verifyAsync(refreshToken, {
        secret: process.env.JWT_REFRESH_SECRET,
      });

      const user = await this.sendWithRetry({ cmd: 'findUserById' }, payload.sub);
      if (!user) {
        throw new UnauthorizedException('Invalid refresh token');
      }

      return this.generateTokens(user);
    } catch (e) {
      throw new UnauthorizedException('Invalid refresh token');
    }
  }

  async forgotPassword(contact: string) {
    const user = await this.sendWithRetry({ cmd: 'findUserByEmailOrMobile' }, { email: contact, mobileNumber: contact });
    if (!user) {
      throw new BadRequestException('User not found');
    }

    const otp = this.generateOtp();
    const hash = await bcrypt.hash(otp, 10);
    await this.sendWithRetry({ cmd: 'updateUserByMicroservice' }, {
      id: user.id,
      resetOtpHash: hash,
      resetOtpExpires: new Date(Date.now() + 10 * 60 * 1000),
    });

    await this.sendOtpEmail(user.email, otp, user);

    return { message: 'OTP sent successfully to your registered email' };
  }

  async verifyOtp(contact: string, otp: string) {
    const user = await this.sendWithRetry({ cmd: 'findUserByEmailOrMobile' }, { email: contact, mobileNumber: contact });
    if (!user || !user.resetOtpHash || !user.resetOtpExpires || user.resetOtpExpires < new Date()) {
      throw new BadRequestException('Invalid or expired OTP');
    }

    const isMatch = await bcrypt.compare(otp, user.resetOtpHash);
    if (!isMatch) {
      throw new BadRequestException('Invalid OTP');
    }

    const resetToken = uuidv4();
    await this.sendWithRetry({ cmd: 'updateUserByMicroservice' }, {
      id: user.id,
      resetToken,
      resetTokenExpires: new Date(Date.now() + 30 * 60 * 1000),
      resetOtpHash: null,
      resetOtpExpires: null,
    });

    return { resetToken };
  }

  async resetPassword(resetToken: string, newPassword: string, confirmPassword: string) {
    if (newPassword !== confirmPassword) {
      throw new BadRequestException('Passwords do not match');
    }

    const user = await this.sendWithRetry({ cmd: 'findUserByResetToken' }, resetToken);
    if (!user || !user.resetTokenExpires || user.resetTokenExpires < new Date()) {
      throw new BadRequestException('Invalid or expired reset token');
    }

    const hashedPassword = await bcrypt.hash(newPassword, 10);
    console.log('Resetting password for user:', user.email, 'New password (before hash):', newPassword, 'Hashed password:', hashedPassword);
    await this.sendWithRetry({ cmd: 'updateUserByMicroservice' }, {
      id: user.id,
      password: hashedPassword,
      resetToken: null,
      resetTokenExpires: null,
      passwordAlreadyHashed: true,
    });

    return {
      message: 'Password reset successfully',
      debug: {
        email: user.email,
        newPasswordBeforeHash: newPassword,
        newPasswordHash: hashedPassword,
      },
    };
  }

  private generateOtp(): string {
    return Math.floor(100000 + Math.random() * 900000).toString();
  }

  private async sendOtpEmail(email: string, otp: string, user: any) {
    const emailContent = `
      Dear ${user.firstName} ${user.lastName},

      You have requested to reset your password. Please use the following OTP to proceed:

      OTP: ${otp}

      This OTP will expire in 10 minutes. If you did not request a password reset, please ignore this email.

      Thank you,
      Your Team
    `;

    const transporter = nodemailer.createTransport({
      service: 'gmail',
      auth: {
        user: process.env.EMAIL_USER,
        pass: process.env.EMAIL_PASS,
      },
    });

    const mailOptions = {
      from: process.env.EMAIL_USER,
      to: email,
      subject: 'Password Reset OTP',
      text: emailContent,
    };

    try {
      await transporter.sendMail(mailOptions);
    } catch (error) {
      console.error('Error sending OTP email:', error);
      throw new BadRequestException('Failed to send OTP email');
    }
  }

  private isEmail(contact: string): boolean {
    const emailRegex = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
    return emailRegex.test(contact);
  }

  private async generateTokens(user: any) {
    const payload = { sub: user.id, email: user.email, role: user.role.name };

    const accessToken = this.jwtService.sign(payload);
    const refreshToken = this.jwtService.sign(payload, {
      secret: process.env.JWT_REFRESH_SECRET,
      expiresIn: '7d',
    });

    return {
      accessToken,
      refreshToken,
      user: {
        id: user.id,
        email: user.email,
        role: user.role.name,
      },
    };
  }
}