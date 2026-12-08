"""AutoWaterSimu 固定版本的 ASM1（11 组分）；参数与阈值沿用原实现。"""
import numpy as np

COMPONENTS = ("X_BH", "X_BA", "X_S", "X_i", "X_ND", "S_O",
              "S_S", "S_NO", "S_NH", "S_ND", "S_ALK")


def safe_div(a, b):
    return a / np.maximum(b, 1e-12)


def reaction(c, params):
    """一行一个反应池；返回各组分浓度变化率，时间单位 h。"""
    bh, ba, xs, _, xnd, o, ss, no, nh, nd, alk = c.T
    uh, ks, koh, kno, ng, b_h, ua, knh, koa, b_a, yh, ya, ixb, ixp, fp, n_h, ka, kh, kx = params.T
    sub = np.where(ss < 5, 0, safe_div(ss, ks + ss))
    aerobic = np.where(o < .01, 0, safe_div(o, koh + o))
    anoxic = np.where(o < 1.5, safe_div(koh, koh + o), 0)
    nitrate = safe_div(no, kno + no)
    ua = np.where((o < .5) | (alk < .5), 0, ua)

    # 此变体采用 Monod 限制项的最小值，保留项目阈值和正负号。
    g_h = np.minimum(sub, aerobic) * (uh * bh / 24)
    dno = ((1 - yh) / 2.86) * (safe_div(-1, yh) * np.minimum(np.minimum(sub, anoxic), nitrate) * ng * (uh * bh / 24))
    dss = dno * safe_div(2.86, 1 - yh)
    g_anox = -dss * yh
    g_a = np.minimum(safe_div(nh, knh + nh), safe_div(o, koa + o)) * (ua * ba / 24)
    decay_h, decay_a = -b_h * bh / 24, -b_a * ba / 24

    # 基质和颗粒有机氮各自按当前与异养菌的比例水解。
    def hydrolysis(particle):
        fraction = np.where(bh <= 0, 0, 1 - safe_div(kx, kx + safe_div(particle, bh)))
        return -kh * fraction * (aerobic * bh + n_h * anoxic * nitrate * bh) / 24

    hyd_s, hyd_n = hydrolysis(xs), hydrolysis(xnd)
    ammon = -ka * nd * bh / 24
    ss_aer = safe_div(-1, yh) * g_h
    no_nitr = safe_div(1, ya) * g_a
    nh_a = -(ixb + safe_div(1, ya)) * g_a
    nh_h, nh_anox = -ixb * g_h, -ixb * g_anox
    return np.column_stack((
        g_h + g_anox + decay_h, g_a + decay_a, -g_h / yh - dss + hyd_s,
        fp * decay_h + fp * decay_a, ixb * (decay_h + decay_a) + (ixb - fp * ixp) * decay_a + hyd_n,
        ss_aer + g_h - 4.57 * no_nitr + g_a, ss_aer + dss - hyd_s,
        dno + no_nitr, nh_a + nh_h + nh_anox - ammon, ammon - hyd_n,
        nh_h/14 + (nh_anox/14 - dno/14) + (nh_a/14 - no_nitr/14) - ammon/14,
    ))
