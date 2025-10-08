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

     async register(userData: RegisterDto) {
  const { firstName, lastName, email, password, mobileNumber, address, city, state, country, roleId } = userData;

  const existingUser = await this.userServiceClient
    .send({ cmd: 'findUserByEmailOrMobile' }, { email, mobileNumber })
    .toPromise();

  if (existingUser) {
    throw new ConflictException('Email or mobile number already exists');
  }

  const hashedPassword = await bcrypt.hash(password, 10);

  // If roleId is passed, use it; otherwise, default to 'customer'
  let role;
  if (roleId) {
    role = await this.userServiceClient.send({ cmd: 'findRoleById' }, roleId).toPromise();
    if (!role) {
      throw new BadRequestException('Invalid role ID');
    }
  } else {
    role = await this.userServiceClient.send({ cmd: 'findRoleByName' }, 'customer').toPromise();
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
    role  // use the chosen role
  };

  const savedUser = await this.userServiceClient.send({ cmd: 'saveUser' }, user).toPromise();

  await this.sendVerificationEmail(savedUser);

  return { message: 'Registration successful! Please verify your email to login.' };
}


     async login(email: string, password: string) {
       const user = await this.userServiceClient.send({ cmd: 'findUserByEmail' }, email).toPromise();
       if (!user) {
         throw new UnauthorizedException('Invalid credentials');
       }

       if (!(await bcrypt.compare(password, user.password))) {
         throw new UnauthorizedException('Invalid credentials');
       }

       if (!user.isEmailVerified) {
         throw new UnauthorizedException('Email not verified. Please verify your email');
       }

       if (!user.role) {
      throw new UnauthorizedException('User has no assigned role');
    }

       await this.userServiceClient.send({ cmd: 'updateUserByMicroservice' }, { id: user.id, lastLogin: new Date() }).toPromise();

       return this.generateTokens(user);
     }

     async verifyEmail(token: string) {
       const user = await this.userServiceClient.send({ cmd: 'findUserByEmailVerificationToken' }, token).toPromise();
       if (!user) {
         throw new BadRequestException('Invalid verification token');
       }

       await this.userServiceClient.send({ cmd: 'updateUserByMicroservice' }, { id: user.id, isEmailVerified: true, emailVerificationToken: null }).toPromise();

       return { message: 'Email verified successfully' };
     }

     private async sendVerificationEmail(user: any) {
       const token = uuidv4();
       await this.userServiceClient.send({ cmd: 'updateUserByMicroservice' }, { id: user.id, emailVerificationToken: token }).toPromise();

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

         const user = await this.userServiceClient.send({ cmd: 'findUserById' }, payload.sub).toPromise();
         if (!user) {
           throw new UnauthorizedException('Invalid refresh token');
         }

         return this.generateTokens(user);
       } catch (e) {
         throw new UnauthorizedException('Invalid refresh token');
       }
     }

     async forgotPassword(contact: string) {
       const user = await this.userServiceClient.send({ cmd: 'findUserByEmailOrMobile' }, { email: contact, mobileNumber: contact }).toPromise();
       if (!user) {
         throw new BadRequestException('User not found');
       }

       const otp = this.generateOtp();
       const hash = await bcrypt.hash(otp, 10);
       await this.userServiceClient.send({ cmd: 'updateUserByMicroservice' }, {
         id: user.id,
         resetOtpHash: hash,
         resetOtpExpires: new Date(Date.now() + 10 * 60 * 1000),
       }).toPromise();

       await this.sendOtpEmail(user.email, otp, user);

       return { message: 'OTP sent successfully to your registered email' };
     }

     async verifyOtp(contact: string, otp: string) {
       const user = await this.userServiceClient.send({ cmd: 'findUserByEmailOrMobile' }, { email: contact, mobileNumber: contact }).toPromise();
       if (!user || !user.resetOtpHash || !user.resetOtpExpires || user.resetOtpExpires < new Date()) {
         throw new BadRequestException('Invalid or expired OTP');
       }

       const isMatch = await bcrypt.compare(otp, user.resetOtpHash);
       if (!isMatch) {
         throw new BadRequestException('Invalid OTP');
       }

       const resetToken = uuidv4();
       await this.userServiceClient.send({ cmd: 'updateUserByMicroservice' }, {
         id: user.id,
         resetToken,
         resetTokenExpires: new Date(Date.now() + 30 * 60 * 1000),
         resetOtpHash: null,
         resetOtpExpires: null,
       }).toPromise();

       return { resetToken };
     }

     async resetPassword(resetToken: string, newPassword: string, confirmPassword: string) {
       if (newPassword !== confirmPassword) {
         throw new BadRequestException('Passwords do not match');
       }

       const user = await this.userServiceClient.send({ cmd: 'findUserByResetToken' }, resetToken).toPromise();
       if (!user || !user.resetTokenExpires || user.resetTokenExpires < new Date()) {
         throw new BadRequestException('Invalid or expired reset token');
       }

       const hashedPassword = await bcrypt.hash(newPassword, 10);
       await this.userServiceClient.send({ cmd: 'updateUserByMicroservice' }, {
         id: user.id,
         password: hashedPassword,
         resetToken: null,
         resetTokenExpires: null,
       }).toPromise();

       return { message: 'Password reset successfully' };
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