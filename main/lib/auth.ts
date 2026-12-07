import { AuthOptions,getServerSession } from "next-auth";
import { NextRequest,NextResponse } from "next/server";
// import { JWT } from "next-auth/jwt";
// import { User } from "next-auth";
import { EmailProvider } from "@/providers/email-provider";
import { SmsProvider } from "@/providers/sms-provider";
import WechatProvider from "@/providers/wechat";
import { PrismaAdapter } from "@auth/prisma-adapter";
import { Role } from "@prisma/client";
import { prisma } from "./prisma";
import { isAppLocale } from "./locale-preference";

// 扩展 Profile 类型以包含微信特定字段
interface WeChatProfile {
  openid: string;
  unionid?: string;
  nickname?: string;
  headimgurl?: string;
}

declare module "next-auth" {
  interface Session {
    user: {
      id?: string;
      openId?: string;
      unionId?: string;
      name?: string | null;
      email?: string | null;
      image?: string | null;
      role?: Role;
      isSystemAdmin?: boolean;
      isSuperAdmin?: boolean;
      preferredLocale?: string;
    };
  }
}

declare module "next-auth/jwt" {
  interface JWT {
    id?: string;
    openId?: string;
    unionId?: string;
    role?: Role;
    image?: string | null;
    isSystemAdmin?: boolean;
    isSuperAdmin?: boolean;
    /** Saved UI language; proxy keeps page requests in this locale. */
    locale?: string;
  }
}

export const authOptions: AuthOptions = {
  adapter: PrismaAdapter(prisma),
  providers: [
    WechatProvider({
      clientId: process.env.NEXT_PUBLIC_WECHAT_CLIENT_ID!,
      clientSecret: process.env.WECHAT_CLIENT_SECRET!,
      redirectUri: `${process.env.NEXTAUTH_URL}/api/auth/callback/wechat`,
    }),
    EmailProvider(),
    SmsProvider(),
  ],
  pages: {
    signIn: "/auth/signin",
    error: "/auth/signin",
  },
  session: {
    strategy: "jwt" as const,
  },
  debug: false,
  callbacks: {
    async redirect({ url, baseUrl }) {
      // console.log('Redirect callback start:', { url, baseUrl });

      // 添加 login 参数到 URL
      const targetUrl = url.startsWith("/")
        ? `${baseUrl}${url}`
        : new URL(url).origin === baseUrl
        ? url
        : baseUrl;

      // 添加 login 参数
      const urlObj = new URL(targetUrl);
      urlObj.searchParams.set("login", "success");

      // console.log('Redirect callback end:', { result: urlObj.toString() });
      return urlObj.toString();
    },
    async jwt({ token, user, account, profile, trigger, session }) {
      // console.log('=== JWT Callback start ===');
      // console.log('token:', token);
      // console.log('user:', user);
      // console.log('account:', account);
      // console.log('profile:', profile);
      // const startTime = Date.now();

      if (account?.provider === "wechat" && profile) {
        const wechatProfile = profile as WeChatProfile;
        token.openId = wechatProfile.openid;
        token.unionId = wechatProfile.unionid;
        token.image = wechatProfile.headimgurl;

        // 只在需要时查询用户角色和系统管理员状态
        if (!token.role && !token.id) {
          // console.log('Fetching user role...');
          const dbAccount = await prisma.account.findUnique({
            where: {
              provider_providerAccountId: {
                provider: account.provider,
                providerAccountId: account.providerAccountId,
              },
            },
            select: {
              user: {
                select: {
                  id: true,
                  role: true,
                  image: true,
                  isSystemAdmin: true,
                  isSuperAdmin: true,
                },
              },
            },
          });

          if (dbAccount?.user) {
            token.id = dbAccount.user.id;
            token.role = dbAccount.user.role;
            token.image = dbAccount.user.image || wechatProfile.headimgurl;
            token.isSystemAdmin = dbAccount.user.isSystemAdmin;
            token.isSuperAdmin = dbAccount.user.isSuperAdmin;
          } else {
            // 使用从 URL 中获取的角色，如果没有则默认为 LEARNER
            token.role = (account.role as Role) || Role.LEARNER;
            token.isSystemAdmin = false;
            token.isSuperAdmin = false;
          }
          // console.log('User role fetched:', token.role);
        }
      }
      // console.log('User in jwt callback:', user);
      if (user) {
        token.id = user.id;
        token.role = (user as any).role;
        token.isSystemAdmin = (user as any).isSystemAdmin;
        token.isSuperAdmin = (user as any).isSuperAdmin;
        const savedLocale = (user as { preferredLocale?: string | null }).preferredLocale;
        token.locale = isAppLocale(savedLocale) ? savedLocale : undefined;
      }

      // The locale switcher calls useSession().update({ locale }) to save the choice on the account.
      if (trigger === "update" && token.id && isAppLocale(session?.locale)) {
        await prisma.user.update({
          where: { id: token.id },
          data: { preferredLocale: session.locale },
        });
        token.locale = session.locale;
      }

      // console.log('JWT Callback end:', {
      //   executionTime: Date.now() - startTime,
      //   token
      // });
      return token;
    },
    async session({ session, token }) {
      // console.log('Session Callback start:', { session, token });
      // const startTime = Date.now();

      if (session.user) {
        session.user.id = token.id;
        session.user.openId = token.openId;
        session.user.unionId = token.unionId;
        session.user.role = token.role;
        session.user.image = token.image;
        session.user.isSystemAdmin = token.isSystemAdmin;
        session.user.isSuperAdmin = token.isSuperAdmin;
        session.user.preferredLocale = token.locale;
      }

      // console.log('Session Callback end:', {
      //   executionTime: Date.now() - startTime,
      //   session
      // });
      return session;
    },
    async signIn({ account, profile, user }) {
      // console.log('=== SignIn Callback start ===');
      // console.log('user:', user);
      // console.log('account:', account);
      // console.log('profile:', profile);
      const startTime = Date.now();

      if (account?.provider === "wechat" && profile) {
        try {
          const wechatProfile = profile as WeChatProfile;
          const webAccountKey = {
            provider: account.provider,
            providerAccountId: account.providerAccountId,
          };
          const webAccountData = {
            ...webAccountKey,
            type: "oauth",
            openId: wechatProfile.openid,
            unionId: wechatProfile.unionid,
            access_token: account.access_token,
            refresh_token: account.refresh_token,
            expires_at: account.expires_at,
            scope: account.scope,
          };

          // 使用事务来确保数据一致性
          await prisma.$transaction(async (tx) => {
            const existingAccount = await tx.account.findUnique({
              where: { provider_providerAccountId: webAccountKey },
              select: {
                id: true,
                unionId: true,
                user: {
                  select: {
                    id: true,
                    wechatAvatar: true,
                  },
                },
              },
            });

            let existingUser = existingAccount?.user;
            if (existingAccount) {
              if (!existingAccount.unionId && wechatProfile.unionid) {
                await tx.account.update({
                  where: { id: existingAccount.id },
                  data: { unionId: wechatProfile.unionid },
                });
              }
            } else if (wechatProfile.unionid) {
              const matches = await tx.account.findMany({
                where: { provider: "wechat", unionId: wechatProfile.unionid },
                distinct: ["userId"],
                take: 2,
                select: { user: { select: { id: true, wechatAvatar: true } } },
              });
              if (matches.length > 1) {
                throw new Error("WeChat unionId matches multiple users");
              }
              existingUser = matches[0]?.user;
              if (existingUser) {
                // 小程序与网页的 openId 不同。补齐 NextAuth 用于精确查找的网页绑定。
                await tx.account.createMany({
                  data: { ...webAccountData, userId: existingUser.id },
                  skipDuplicates: true,
                });
                const binding = await tx.account.findUniqueOrThrow({
                  where: { provider_providerAccountId: webAccountKey },
                  select: { userId: true },
                });
                if (binding.userId !== existingUser.id) {
                  throw new Error("WeChat web account is linked to another user");
                }
              }
            }

            if (!existingUser) {
              await tx.user.create({
                data: {
                  name:
                    wechatProfile.nickname ||
                    `User_${Math.random().toString(36).substring(7)}`,
                  wechatAvatar: wechatProfile.headimgurl,
                  accounts: { create: webAccountData },
                },
              });
            } else if (!existingUser.wechatAvatar && wechatProfile.headimgurl) {
              await tx.user.update({
                where: { id: existingUser.id },
                data: { wechatAvatar: wechatProfile.headimgurl },
              });
            }
          });

          // console.log('SignIn Callback end:', {
          //   executionTime: Date.now() - startTime,
          //   success: true,
          //   userId: result.id
          // });
          return true;
        } catch (error) {
          console.error("Error in signIn callback:", error);
          console.log("SignIn Callback end with error:", {
            executionTime: Date.now() - startTime,
            error,
          });
          return false;
        }
      }

      if (account?.provider === "email" && user && user.email) {
        try {
          // console.log('Processing email login...');

          // 使用事务来确保数据一致性
          await prisma.$transaction(async (tx) => {
            // 检查是否已存在邮箱账号记录
            const existingAccount = await tx.account.findFirst({
              where: {
                provider: "email",
                providerAccountId: user.email,
              },
              select: {
                id: true,
                user: {
                  select: {
                    id: true,
                    role: true,
                    isSystemAdmin: true,
                  },
                },
              },
            });

            if (!existingAccount) {
              // console.log('Creating email account record...');
              // 为邮箱用户创建 Account 记录
              await tx.account.create({
                data: {
                  type: "credentials",
                  provider: "email",
                  providerAccountId: user.email || "",
                  userId: user.id,
                },
              });
              // console.log('Email account record created');
            }

            return existingAccount?.user || user;
          });

          // console.log('SignIn Callback end:', {
          //   executionTime: Date.now() - startTime,
          //   success: true,
          //   userId: user.id
          // });
          return true;
        } catch (error) {
          console.error("Error in email signIn callback:", error);
          console.log("SignIn Callback end with error:", {
            executionTime: Date.now() - startTime,
            error,
          });
          return false;
        }
      }

      // SMS provider handling
      if (account?.provider === "sms" && user) {
        try {
          const userWithPhone = user as { phoneNumber?: string };
          if (!userWithPhone.phoneNumber) {
            return true;
          }

          // 使用事务来确保数据一致性
          await prisma.$transaction(async (tx) => {
            // 检查是否已存在短信账号记录
            const existingAccount = await tx.account.findFirst({
              where: {
                provider: "sms",
                providerAccountId: userWithPhone.phoneNumber,
              },
              select: {
                id: true,
              },
            });

            if (!existingAccount) {
              // 为短信用户创建 Account 记录
              await tx.account.create({
                data: {
                  type: "credentials",
                  provider: "sms",
                  providerAccountId: userWithPhone.phoneNumber || "",
                  userId: user.id,
                },
              });
            }

            return user;
          });

          return true;
        } catch (error) {
          console.error("Error in SMS signIn callback:", error);
          return false;
        }
      }

      // console.log('SignIn Callback end:', {
      //   executionTime: Date.now() - startTime,
      //   success: true
      // });
      return true;
    },
  },
};

export async function getAuthSession() {
  return await getServerSession(authOptions);
}

// 基础认证检查
export async function requireAuth(
  req: NextRequest,
  handler: (req: NextRequest, userId: string) => Promise<NextResponse>
) {
  const session = await getAuthSession();

  if (!session?.user?.id) {
    return NextResponse.json(
      { error: "Authentication required" },
      { status: 401 }
    );
  }

  return handler(req, session.user.id);
}

// 标记员权限检查
export async function requireMarker(
  req: NextRequest,
  handler: (req: NextRequest, userId: string) => Promise<NextResponse>
) {
  const session = await getAuthSession();

  if (!session?.user?.id) {
    return NextResponse.json(
      { error: "Authentication required" },
      { status: 401 }
    );
  }

  if (
    session.user.role !== Role.TAGGER_PARTNER &&
    session.user.role !== Role.TAGGER_OUTSOURCING
  ) {
    return NextResponse.json(
      { error: "Permission denied. Marker role required." },
      { status: 403 }
    );
  }

  return handler(req, session.user.id);
}

export async function hasPlatformAdminAccess(userId?: string) {
  if (!userId) return false;
  const user = await prisma.user.findUnique({ where: { id: userId }, select: { status: true, isSystemAdmin: true, isSuperAdmin: true } });
  return user?.status === "ACTIVE" && (user.isSystemAdmin || user.isSuperAdmin);
}

// 管理员权限检查
export async function requireAdmin(
  req: NextRequest,
  handler: (req: NextRequest, userId: string) => Promise<NextResponse>
) {
  const session = await getAuthSession();

  if (!session?.user?.id) {
    return NextResponse.json(
      { error: "Authentication required" },
      { status: 401 }
    );
  }

  const current = await prisma.user.findUnique({ where: { id: session.user.id }, select: { isSystemAdmin: true, isSuperAdmin: true, status: true } });
  if (current?.status !== "ACTIVE" || (!current.isSystemAdmin && !current.isSuperAdmin)) {
    return NextResponse.json({ error: "Permission denied. Admin access required." }, { status: 403 });
  }

  return handler(req, session.user.id);
}

// 超级管理员权限检查。始终读取数据库，避免权限变更后旧 JWT 继续越权。
export async function requireSuperAdmin(
  req: NextRequest,
  handler: (req: NextRequest, userId: string) => Promise<NextResponse>
) {
  const session = await getAuthSession();

  if (!session?.user?.id) {
    return NextResponse.json(
      { error: "Authentication required" },
      { status: 401 }
    );
  }

  const user = await prisma.user.findUnique({
    where: { id: session.user.id },
    select: { isSuperAdmin: true, status: true },
  });

  if (!user?.isSuperAdmin || user.status !== "ACTIVE") {
    return NextResponse.json(
      { error: "Permission denied. Super admin access required." },
      { status: 403 }
    );
  }

  return handler(req, session.user.id);
}

// 公共 API 处理
export async function publicApi(
  req: NextRequest,
  handler: (req: NextRequest) => Promise<NextResponse>
) {
  try {
    return await handler(req);
  } catch (error) {
    console.error(error);
    return NextResponse.json(
      { error: "Internal server error" },
      { status: 500 }
    );
  }
}
