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
        port: 3005,
      },
    });
  }

  async sendWithRetry(pattern: any, data: any, retries = 3, delay = 1000) {
    for (let attempt = 1; attempt <= retries; attempt++) {
      try {
        console.log(`Sending ${pattern.cmd}, attempt ${attempt}, data:`, JSON.stringify(data));
        return await this.userServiceClient.send(pattern, data).toPromise();
      } catch (error) {
        console.error(`Attempt ${attempt} failed for ${pattern.cmd}:`, error.message);
        if (attempt === retries) throw new BadRequestException(`Failed to execute ${pattern.cmd}: ${error.message}`);
        await new Promise((resolve) => setTimeout(resolve, delay));
      }
    }
  }

   testMessage(): string {
    return 'Hello World!';
  }

  async register(userData: RegisterDto) {
    const { firstName, lastName, email, password, mobileNumber, address, city, state, country, roleId, domain } = userData;

    const existingUser = await this.sendWithRetry({ cmd: 'findUserByEmailOrMobile' }, { email, mobileNumber });
    if (existingUser) {
      throw new ConflictException('Email or mobile number already exists');
    }

    let targetDatabase: string;
    let role;

    // Map role IDs to names for consistency
    const roleIdMap = {
      '810a2eec-751f-4ec1-a42b-e1a1d00684ce': 'personal',
      '2bc8ab7d-2387-4c32-8452-bfd78b71991d': 'business',
    };

    // Determine the target database
    if (roleId) {
      try {
        role = await this.sendWithRetry({ cmd: 'findRoleById' }, roleId);
        console.log(`Role retrieved for roleId ${roleId}:`, role);
        if (!role) {
          console.warn(`Role with ID ${roleId} not found, using fallback from roleIdMap`);
          role = { id: roleId, name: roleIdMap[roleId] || 'personal' };
        }
      } catch (error) {
        console.warn(`Initial role check failed for roleId ${roleId}:`, error.message);
        role = { id: roleId, name: roleIdMap[roleId] || 'personal' }; // Fallback to mapped role name
      }

      console.log(`Processing role: ${role.name} (ID: ${roleId})`);
      if (role.name.toLowerCase() === 'personal') {
        try {
          targetDatabase = await this.sendWithRetry({ cmd: 'getPersonalDatabase' }, {});
          console.log(`Assigned personal database: ${targetDatabase}`);
        } catch (error) {
          console.error(`Failed to get personal database:`, error.message);
          throw new BadRequestException(`Failed to determine personal database: ${error.message}`);
        }
      } else if (role.name.toLowerCase() === 'business') {
        if (!domain) {
          throw new BadRequestException('Domain is required for business users');
        }
        try {
          targetDatabase = await this.sendWithRetry({ cmd: 'getBusinessDatabase' }, { email, domain });
          console.log(`Assigned business database: ${targetDatabase} for domain ${domain}`);
        } catch (error) {
          console.error(`Failed to get business database for ${email} with domain ${domain}:`, error.message);
          throw new BadRequestException(`Failed to create business database: ${error.message}`);
        }
      } else {
        console.error(`Unsupported role name: ${role.name}`);
        throw new BadRequestException(`Unsupported role '${role.name}' for database allocation`);
      }
    } else {
      try {
        targetDatabase = await this.sendWithRetry({ cmd: 'getPersonalDatabase' }, {});
        console.log(`Assigned default personal database: ${targetDatabase}`);
      } catch (error) {
        console.error(`Failed to get default personal database:`, error.message);
        throw new BadRequestException(`Failed to determine default database: ${error.message}`);
      }
    }

    // Set database connection
    try {
      await this.sendWithRetry({ cmd: 'setDatabaseConnection' }, { database: targetDatabase });
    } catch (error) {
      console.error(`Failed to set database connection to ${targetDatabase}:`, error.message);
      throw new BadRequestException(`Failed to set database connection: ${error.message}`);
    }

    // Validate or fetch role in the target database
    if (roleId) {
      try {
        role = await this.sendWithRetry({ cmd: 'findRoleById' }, roleId);
        console.log(`Role validated in target database ${targetDatabase}:`, role);
        if (!role) {
          throw new BadRequestException(`Role with ID ${roleId} not found in database ${targetDatabase}`);
        }
      } catch (error) {
        console.warn(`Role ${roleId} not found in ${targetDatabase}, attempting to use role name ${roleIdMap[roleId] || 'personal'}`);
        role = await this.sendWithRetry({ cmd: 'findRoleByName' }, roleIdMap[roleId] || 'personal');
        if (!role) {
          throw new BadRequestException(`Role ${roleIdMap[roleId] || 'personal'} not found in database ${targetDatabase}`);
        }
      }
    } else {
      role = await this.sendWithRetry({ cmd: 'findRoleByName' }, 'personal');
      if (!role) {
        throw new BadRequestException(`Default role 'personal' not found in database ${targetDatabase}`);
      }
    }

    const hashedPassword = await bcrypt.hash(password, 10);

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
      database: targetDatabase,
      emailVerificationToken: uuidv4(),
    };

    try {
      const savedUser = await this.sendWithRetry({ cmd: 'saveUser' }, user);
      await this.sendVerificationEmail(savedUser);
      return { message: 'Registration successful! Please verify your email to login.' };
    } catch (error) {
      console.error(`Failed to save user in ${targetDatabase}:`, error.message);
      throw new BadRequestException(`Failed to save user: ${error.message}`);
    }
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

      await this.sendWithRetry({ cmd: 'setDatabaseConnection' }, { database: user.database });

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
      await this.sendWithRetry({ cmd: 'updateUserByMicroservice' }, { id: user.id, lastLogin: new Date(), database: user.database });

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

    await this.sendWithRetry({ cmd: 'setDatabaseConnection' }, { database: user.database });
    await this.sendWithRetry({ cmd: 'updateUserByMicroservice' }, { id: user.id, isEmailVerified: true, emailVerificationToken: null, database: user.database });

    return { message: 'Email verified successfully' };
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

      await this.sendWithRetry({ cmd: 'setDatabaseConnection' }, { database: user.database });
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

    await this.sendWithRetry({ cmd: 'setDatabaseConnection' }, { database: user.database });

    const otp = this.generateOtp();
    const hash = await bcrypt.hash(otp, 10);
    await this.sendWithRetry({ cmd: 'updateUserByMicroservice' }, {
      id: user.id,
      resetOtpHash: hash,
      resetOtpExpires: new Date(Date.now() + 10 * 60 * 1000),
      database: user.database,
    });

    await this.sendOtpEmail(user.email, otp, user);

    return { message: 'OTP sent successfully to your registered email' };
  }

  async verifyOtp(contact: string, otp: string) {
    const user = await this.sendWithRetry({ cmd: 'findUserByEmailOrMobile' }, { email: contact, mobileNumber: contact });
    if (!user || !user.resetOtpHash || !user.resetOtpExpires || user.resetOtpExpires < new Date()) {
      throw new BadRequestException('Invalid or expired OTP');
    }

    await this.sendWithRetry({ cmd: 'setDatabaseConnection' }, { database: user.database });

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
      database: user.database,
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

    await this.sendWithRetry({ cmd: 'setDatabaseConnection' }, { database: user.database });

    const hashedPassword = await bcrypt.hash(newPassword, 10);
    console.log('Resetting password for user:', user.email, 'New password (before hash):', newPassword, 'Hashed password:', hashedPassword);
    await this.sendWithRetry({ cmd: 'updateUserByMicroservice' }, {
      id: user.id,
      password: hashedPassword,
      resetToken: null,
      resetTokenExpires: null,
      passwordAlreadyHashed: true,
      database: user.database,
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

  private async sendVerificationEmail(user: any) {
  const token = uuidv4();
  await this.sendWithRetry({ cmd: 'updateUserByMicroservice' }, { 
    id: user.id, 
    emailVerificationToken: token,
    database: user.database 
  });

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
    host: process.env.EMAIL_HOST,
    port: Number(process.env.EMAIL_PORT),
    auth: {
      user: process.env.EMAIL_USER,
      pass: process.env.EMAIL_PASS,
    },
  });

  try {
    await transporter.sendMail({
      from: process.env.EMAIL_FROM,
      to: user.email,
      subject: 'Verify Your Email Address to Complete Registration',
      text: emailContent,
    });
    console.log(`Verification email sent to ${user.email}`);
  } catch (error) {
    console.error('Error sending verification email:', error);
    throw new BadRequestException('Failed to send verification email');
  }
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
    host: process.env.EMAIL_HOST,
    port: Number(process.env.EMAIL_PORT),
    auth: {
      user: process.env.EMAIL_USER,
      pass: process.env.EMAIL_PASS,
    },
  });

  try {
    await transporter.sendMail({
      from: process.env.EMAIL_FROM,
      to: email,
      subject: 'Password Reset OTP',
      text: emailContent,
    });
    console.log(`OTP email sent to ${email}`);
  } catch (error) {
    console.error('Error sending OTP email:', error);
    throw new BadRequestException('Failed to send OTP email');
  }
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