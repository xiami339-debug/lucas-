package com.demo.horizon.ui

import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.Card
import androidx.compose.material3.CardDefaults
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp

@Composable
fun HomeScreen() {
    Column(
        modifier = Modifier
            .fillMaxSize()
            .background(Color(0xFFF8F6F5))
            .padding(horizontal = 20.dp, vertical = 16.dp),
        verticalArrangement = Arrangement.spacedBy(20.dp)
    ) {
        // 品牌区
        Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
            Text(
                text = "水平线施工",
                fontSize = 26.sp,
                fontWeight = FontWeight.Bold,
                color = Color(0xFF242424)
            )
            Spacer(modifier = Modifier.width(21.dp).height(3.dp).background(Color(0xFFFFD600)))
            Text(
                text = "记录缔造的每一个瞬间",
                fontSize = 13.sp,
                color = Color(0xFF858585)
            )
        }

        // 服务快捷入口
        Card(
            modifier = Modifier.fillMaxWidth(),
            shape = RoundedCornerShape(6.dp),
            colors = CardDefaults.cardColors(containerColor = Color(0xFFFFFFFF))
        ) {
            Row(
                modifier = Modifier
                    .fillMaxWidth()
                    .padding(horizontal = 8.dp, vertical = 14.dp),
                horizontalArrangement = Arrangement.spacedBy(6.dp),
                verticalAlignment = Alignment.CenterVertically
            ) {
                Column(
                    modifier = Modifier.width(106.dp),
                    horizontalAlignment = Alignment.CenterHorizontally,
                    verticalArrangement = Arrangement.spacedBy(5.dp)
                ) {
                    Text(text = "♧", fontSize = 25.sp, color = Color(0xFF595950), textAlign = TextAlign.Center)
                    Button(
                        onClick = {},
                        modifier = Modifier.width(106.dp).height(30.dp),
                        contentPadding = PaddingValues(0.dp),
                        colors = ButtonDefaults.buttonColors(containerColor = Color(0xFFFFFFFF))
                    ) {
                        Text("关于我们", fontSize = 13.sp, fontWeight = FontWeight.SemiBold, color = Color(0xFF242424))
                    }
                    Text(text = "了解更多", fontSize = 11.sp, color = Color(0xFF858585))
                }
                Column(
                    modifier = Modifier.width(106.dp),
                    horizontalAlignment = Alignment.CenterHorizontally,
                    verticalArrangement = Arrangement.spacedBy(5.dp)
                ) {
                    Text(text = "☷", fontSize = 25.sp, color = Color(0xFF595950), textAlign = TextAlign.Center)
                    Button(
                        onClick = {},
                        modifier = Modifier.width(106.dp).height(30.dp),
                        contentPadding = PaddingValues(0.dp),
                        colors = ButtonDefaults.buttonColors(containerColor = Color(0xFFFFFFFF))
                    ) {
                        Text("服务流程", fontSize = 13.sp, fontWeight = FontWeight.SemiBold, color = Color(0xFF242424))
                    }
                    Text(text = "标准化施工流程", fontSize = 10.sp, color = Color(0xFF858585))
                }
                Column(
                    modifier = Modifier.width(106.dp),
                    horizontalAlignment = Alignment.CenterHorizontally,
                    verticalArrangement = Arrangement.spacedBy(5.dp)
                ) {
                    Text(text = "◇", fontSize = 25.sp, color = Color(0xFF595950), textAlign = TextAlign.Center)
                    Button(
                        onClick = {},
                        modifier = Modifier.width(106.dp).height(30.dp),
                        contentPadding = PaddingValues(0.dp),
                        colors = ButtonDefaults.buttonColors(containerColor = Color(0xFFFFFFFF))
                    ) {
                        Text("施工辅材", fontSize = 13.sp, fontWeight = FontWeight.SemiBold, color = Color(0xFF242424))
                    }
                    Text(text = "环保辅材清单", fontSize = 11.sp, color = Color(0xFF858585))
                }
            }
        }

        // 在建工地
        Column(verticalArrangement = Arrangement.spacedBy(7.dp)) {
            Row(
                horizontalArrangement = Arrangement.spacedBy(36.dp),
                verticalAlignment = Alignment.CenterVertically
            ) {
                Text(
                    text = "在建工地",
                    modifier = Modifier.width(201.dp),
                    fontSize = 19.sp,
                    fontWeight = FontWeight.Bold,
                    color = Color(0xFF242424)
                )
                Button(
                    onClick = {},
                    modifier = Modifier.width(116.dp).height(40.dp),
                    contentPadding = PaddingValues(0.dp),
                    colors = ButtonDefaults.buttonColors(
                        containerColor = Color(0xFFF8F6F5),
                        contentColor = Color(0xFF0072D9)
                    )
                ) {
                    Text("添加项目", fontSize = 14.sp, color = Color(0xFF0072D9))
                }
            }
            Spacer(modifier = Modifier.width(18.dp).height(2.dp).background(Color(0xFFFFD600)))
        }

        // 第一个项目卡片
        Card(
            modifier = Modifier.fillMaxWidth(),
            shape = RoundedCornerShape(3.dp),
            colors = CardDefaults.cardColors(containerColor = Color(0xFFFFFFFF))
        ) {
            Column {
                Row(
                    modifier = Modifier
                        .fillMaxWidth()
                        .height(128.dp)
                        .background(Color(0xFFD8C6B1))
                        .padding(horizontal = 12.dp),
                    verticalAlignment = Alignment.CenterVertically
                ) {
                    Text(text = "原木风客餐厅 · 封面图片待补充", fontSize = 12.sp, color = Color(0xFF75634F))
                }
                Row(
                    modifier = Modifier
                        .fillMaxWidth()
                        .background(Color(0xFFEAE1D7))
                        .padding(horizontal = 12.dp, vertical = 6.dp),
                    horizontalArrangement = Arrangement.spacedBy(123.dp),
                    verticalAlignment = Alignment.CenterVertically
                ) {
                    Text(text = "▏开工保护", modifier = Modifier.width(100.dp), fontSize = 12.sp, color = Color(0xFF6B604F))
                    Button(
                        onClick = {},
                        modifier = Modifier.width(106.dp).height(30.dp),
                        contentPadding = PaddingValues(0.dp),
                        colors = ButtonDefaults.buttonColors(containerColor = Color(0xFF806B53))
                    ) {
                        Text("调整封面", fontSize = 12.sp, color = Color(0xFFFFFFFF))
                    }
                }
                Column(
                    modifier = Modifier
                        .fillMaxWidth()
                        .padding(horizontal = 12.dp, vertical = 12.dp),
                    verticalArrangement = Arrangement.spacedBy(10.dp)
                ) {
                    Row(
                        horizontalArrangement = Arrangement.spacedBy(9.dp),
                        verticalAlignment = Alignment.CenterVertically
                    ) {
                        Text(text = "丹霞新苑5栋1404", modifier = Modifier.width(282.dp), fontSize = 17.sp, color = Color(0xFF292929))
                        Button(
                            onClick = {},
                            modifier = Modifier.width(38.dp).height(34.dp),
                            contentPadding = PaddingValues(0.dp),
                            colors = ButtonDefaults.buttonColors(containerColor = Color(0xFFFFFFFF))
                        ) {
                            Text("⌫", fontSize = 20.sp, color = Color(0xFF454545))
                        }
                    }
                    Text(text = "90m² · 设计机构 水平线", fontSize = 12.sp, color = Color(0xFF858585))
                    Row(
                        horizontalArrangement = Arrangement.spacedBy(9.dp),
                        verticalAlignment = Alignment.CenterVertically
                    ) {
                        Text(text = "施工进度", modifier = Modifier.width(282.dp), fontSize = 13.sp, color = Color(0xFF292929))
                        Text(text = "0%", modifier = Modifier.width(38.dp), fontSize = 13.sp, color = Color(0xFF0072D9), textAlign = TextAlign.End)
                    }
                    Spacer(
                        modifier = Modifier
                            .fillMaxWidth()
                            .height(4.dp)
                            .background(Color(0xFFE6E6E6), RoundedCornerShape(2.dp))
                    )
                    Row(
                        horizontalArrangement = Arrangement.spacedBy(8.dp),
                        verticalAlignment = Alignment.CenterVertically
                    ) {
                        Button(
                            onClick = {},
                            modifier = Modifier.width(94.dp).height(38.dp),
                            contentPadding = PaddingValues(0.dp),
                            colors = ButtonDefaults.buttonColors(containerColor = Color(0xFFFFFFFF))
                        ) {
                            Text("地址及密码", fontSize = 12.sp, color = Color(0xFF858585))
                        }
                        Button(
                            onClick = {},
                            modifier = Modifier.width(94.dp).height(38.dp),
                            contentPadding = PaddingValues(0.dp),
                            colors = ButtonDefaults.buttonColors(containerColor = Color(0xFFFFFFFF))
                        ) {
                            Text("查看导航", fontSize = 12.sp, color = Color(0xFF858585))
                        }
                        Button(
                            onClick = {},
                            modifier = Modifier.width(125.dp).height(34.dp),
                            contentPadding = PaddingValues(0.dp),
                            shape = RoundedCornerShape(4.dp),
                            colors = ButtonDefaults.buttonColors(containerColor = Color(0xFFFFFFFF))
                        ) {
                            Text("项目详情 →", fontSize = 13.sp, color = Color(0xFF292929))
                        }
                    }
                }
            }
        }

        // 底部导航
        Row(
            modifier = Modifier
                .fillMaxWidth()
                .background(Color(0xFFFFFFFF))
                .padding(vertical = 8.dp),
            horizontalArrangement = Arrangement.spacedBy(3.dp),
            verticalAlignment = Alignment.CenterVertically
        ) {
            Button(
                onClick = {},
                modifier = Modifier.width(86.dp).height(64.dp),
                contentPadding = PaddingValues(0.dp),
                colors = ButtonDefaults.buttonColors(containerColor = Color(0xFFFFFFFF))
            ) {
                Text("⌂ 首页", fontSize = 14.sp, color = Color(0xFF0069BA))
            }
            Button(
                onClick = {},
                modifier = Modifier.width(86.dp).height(64.dp),
                contentPadding = PaddingValues(0.dp),
                colors = ButtonDefaults.buttonColors(containerColor = Color(0xFFFFFFFF))
            ) {
                Text("▱ 工作台", fontSize = 14.sp, color = Color(0xFF454A44))
            }
            Button(
                onClick = {},
                modifier = Modifier.width(86.dp).height(64.dp),
                contentPadding = PaddingValues(0.dp),
                colors = ButtonDefaults.buttonColors(containerColor = Color(0xFFFFFFFF))
            ) {
                Text("▤ 记账", fontSize = 14.sp, color = Color(0xFF454A44))
            }
            Button(
                onClick = {},
                modifier = Modifier.width(86.dp).height(64.dp),
                contentPadding = PaddingValues(0.dp),
                colors = ButtonDefaults.buttonColors(containerColor = Color(0xFFFFFFFF))
            ) {
                Text("♙ 我的", fontSize = 14.sp, color = Color(0xFF454A44))
            }
        }
    }
}
