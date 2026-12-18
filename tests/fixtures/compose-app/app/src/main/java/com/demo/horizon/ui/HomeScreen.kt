package com.demo.horizon.ui

import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Button
import androidx.compose.material3.Card
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp

@Composable
fun HomeScreen() {
    Column(
        modifier = Modifier
            .fillMaxWidth()
            .background(Color(0xFFF8F6F5))
            .padding(20.dp),
    ) {
        Text(
            text = "水平线施工",
            fontSize = 26.sp,
            fontWeight = FontWeight.Bold,
            color = Color(0xFF242424),
        )
        Spacer(modifier = Modifier.height(3.dp).width(21.dp).background(Color(0xFFFFD600)))
        Text(text = "记录缔造的每一个瞬间", fontSize = 13.sp, color = Color(0xFF858585))
        Row(modifier = Modifier.padding(top = 20.dp)) {
            Button(onClick = { }) {
                Text(text = "关于我们", fontSize = 13.sp, fontWeight = FontWeight.SemiBold)
            }
            Button(onClick = { }) {
                Text(text = "服务流程", fontSize = 13.sp)
            }
        }
        Card(modifier = Modifier.fillMaxWidth().clip(RoundedCornerShape(6.dp))) {
            Column(modifier = Modifier.padding(12.dp)) {
                Text(text = "丹霞新苑5栋1404", fontSize = 15.sp, fontWeight = FontWeight.SemiBold)
                Text(text = "90m² · 设计机构 水平线", fontSize = 12.sp, color = Color(0xFF858585))
            }
        }
    }
}

@Composable
fun ProjectDetailScreen() {
    Column(modifier = Modifier.padding(16.dp)) {
        Text(text = "项目详情", fontSize = 20.sp)
    }
}
